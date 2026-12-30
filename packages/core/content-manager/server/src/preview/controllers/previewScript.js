/* eslint-disable */
// @ts-check

/**
 * STANDALONE PREVIEW SCRIPT
 *
 * This file is NOT bundled. It is served verbatim by the content-manager server
 * (GET /content-manager/preview/script) and injected into the user's site inside
 * the preview iframe by the admin (over postMessage, the STRAPI_SCRIPT event).
 *
 * Because it runs in the user's page, it CANNOT use any imports or refer to any
 * variable outside of its own scope. Everything it needs is either defined within
 * `previewScript` or passed in through the `config` argument that the admin injects
 * at invocation time. Writing in JS and keeping it out of any bundler is deliberate:
 * it guarantees the served text is exactly what's written here (no helper hoisting, no wrapping),
 * which is what makes it safe to evaluate as-is in the iframe.
 */

/**
 * @typedef {Object} PreviewScriptColors
 * @property {string} highlightHoverColor
 * @property {string} highlightActiveColor
 */

/**
 * @typedef {typeof import('../../../../admin/src/preview/utils/constants').INTERNAL_EVENTS} InternalEvents
 */

/**
 * @typedef {Object} PreviewScriptConfig
 * @property {PreviewScriptColors} colors
 * @property {InternalEvents} events Internal event names, owned by the admin (INTERNAL_EVENTS).
 * @property {string} parentOrigin Admin panel origin used to validate and target postMessage traffic.
 */

/**
 * @typedef {Object} WindowExtensions
 * @property {string} [STRAPI_HIGHLIGHT_HOVER_COLOR] Optional override for the highlight hover color, injected by the admin.
 * @property {string} [STRAPI_HIGHLIGHT_ACTIVE_COLOR] Optional override for the highlight active color, injected by the admin.
 * @property {boolean} [STRAPI_DISABLE_STEGA_DECODING] Optional flag to disable steganography decoding, injected by the admin.
 * @property {() => void} [__strapi_previewCleanup] Optional cleanup function, injected by the admin.
 * @property {number} [__strapi_previewRunId] Id of the latest run of this script in the page.
 */

/**
 * @param {PreviewScriptConfig} config
 */
function previewScript(config) {
  const { colors, events: INTERNAL_EVENTS, parentOrigin } = config;

  /** @type {typeof window & WindowExtensions} */
  const win = window;

  // The script can be injected more than once in the same page (e.g. React StrictMode or a
  // remount posting previewReady twice). Only the latest run may set up; see Orchestration.
  const runId = (win.__strapi_previewRunId ?? 0) + 1;
  win.__strapi_previewRunId = runId;

  /* -----------------------------------------------------------------------------------------------
   * Params
   * ---------------------------------------------------------------------------------------------*/
  const HIGHLIGHT_PADDING = 2; // in pixels
  const HIGHLIGHT_HOVER_COLOR = win.STRAPI_HIGHLIGHT_HOVER_COLOR ?? colors.highlightHoverColor;
  const HIGHLIGHT_ACTIVE_COLOR = win.STRAPI_HIGHLIGHT_ACTIVE_COLOR ?? colors.highlightActiveColor;
  const HIGHLIGHT_STYLES_ID = 'strapi-preview-highlight-styles';
  const DOUBLE_CLICK_TIMEOUT = 300; // milliseconds to wait for potential double-click

  const DISABLE_STEGA_DECODING = win.STRAPI_DISABLE_STEGA_DECODING ?? false;
  const SOURCE_ATTRIBUTE = 'data-strapi-source';

  /**
   * Sources this script decoded are kept here rather than written onto the page. Setting
   * data-strapi-source on markup the framework rendered makes hydration report an
   * attribute mismatch and throw the tree away. A frontend may still render the attribute
   * itself, so every read honours both: the attribute first, then what we decoded.
   */
  const decodedSources = new WeakMap();
  const decodedElements = new Set();

  /**
   * Writing data-strapi-source fired an attribute mutation that kept highlights in sync.
   * Sources kept in memory fire nothing, so changes are queued here and handed, once per
   * microtask like mutation records, to the highlight observer (see setupObservers).
   * @type {Set<Element>}
   */
  const pendingSourceChanges = new Set();
  /** @type {((element: Element) => void) | null} */
  let sourceChangeHandler = null;

  /** @param {Element} element */
  const notifySourceChange = (element) => {
    if (pendingSourceChanges.size === 0) {
      queueMicrotask(() => {
        const elements = Array.from(pendingSourceChanges);
        pendingSourceChanges.clear();
        if (sourceChangeHandler) elements.forEach(sourceChangeHandler);
      });
    }
    pendingSourceChanges.add(element);
  };

  /**
   * @param {Element} element
   * @param {string} source
   */
  const writeSource = (element, source) => {
    if (decodedSources.get(element) === source) return;
    decodedSources.set(element, source);
    decodedElements.add(element);
    notifySourceChange(element);
  };

  /**
   * Drops a decoded source without notifying, for elements that already left the page.
   * @param {Element} element
   * @returns {boolean} whether there was a decoded source to drop
   */
  const forgetDecodedSource = (element) => {
    decodedElements.delete(element);
    return decodedSources.delete(element);
  };

  /**
   * @param {Element | null | undefined} element
   * @returns {string | null}
   */
  const readSource = (element) => {
    if (!element) return null;
    return element.getAttribute(SOURCE_ATTRIBUTE) ?? decodedSources.get(element) ?? null;
  };

  /** @param {Element} element */
  const hasSource = (element) => readSource(element) !== null;

  /**
   * Only called once the user is editing media, long after hydration, so removing an
   * attribute the frontend rendered itself is as safe here as it always was.
   * @param {Element} element
   */
  const clearSource = (element) => {
    const hadDecodedSource = forgetDecodedSource(element);
    if (element.hasAttribute(SOURCE_ATTRIBUTE)) {
      element.removeAttribute(SOURCE_ATTRIBUTE);
    } else if (hadDecodedSource) {
      notifySourceChange(element);
    }
  };

  /** @returns {Element[]} every element carrying a source, from either origin */
  const allSourcedElements = () => {
    /** @type {Element[]} */
    const result = [];
    document.querySelectorAll(`[${SOURCE_ATTRIBUTE}]`).forEach((element) => result.push(element));
    decodedElements.forEach((element) => {
      if (!element.isConnected) {
        forgetDecodedSource(element);
        return;
      }
      if (!element.hasAttribute(SOURCE_ATTRIBUTE)) result.push(element);
    });
    return result;
  };

  const OVERLAY_ID = 'strapi-preview-overlay';

  /* -----------------------------------------------------------------------------------------------
   * Utils
   * ---------------------------------------------------------------------------------------------*/

  /**
   * @param {InternalEvents[keyof InternalEvents]} type
   * @param {unknown} payload
   */
  const sendMessage = (type, payload) => {
    window.parent.postMessage({ type, payload }, parentOrigin);
  };

  /**
   * @param {string} path
   */
  const getElementsByPath = (path) => {
    return allSourcedElements().filter((element) =>
      (readSource(element) || '').includes(`path=${path}`)
    );
  };

  /**
   * Group key for the highlight manager. For most fields this is the raw
   * source attribute (so identical sources share one highlight, which is what
   * gives multi-media galleries their single bounding box). For blocks fields,
   * every encoded marker shares the same `path` and `fieldPath` (the blocks
   * field path). We drop `path` from the key so all marked elements cluster
   * into a single highlight whose rect spans the entire rendered field.
   * @param {string} sourceAttr
   * @returns {string}
   */
  const deriveGroupKey = (sourceAttr) => {
    const params = new URLSearchParams(sourceAttr);
    const fieldPath = params.get('fieldPath');
    if (!fieldPath) return sourceAttr;
    params.delete('path');
    return params.toString();
  };

  /**
   * Returns true when value looks like a Strapi blocks AST. Inlined here because
   * this script is serialised and injected into iframes where imports are unavailable.
   * @param {unknown} value
   * @returns {boolean}
   */
  const isBlocksValue = (value) => {
    if (!Array.isArray(value) || value.length === 0) return false;
    return value.every(
      (n) =>
        n !== null &&
        typeof n === 'object' &&
        'type' in n &&
        'children' in n &&
        Array.isArray(/** @type {{ children: unknown }} */ (n).children)
    );
  };

  /**
   * Blocks and rich text live updates are rendered by the host frontend (e.g. via BlocksRenderer).
   * Re-dispatch the change on the iframe window so integrators can subscribe with
   * `window.addEventListener('strapiFieldChange', …)` without the preview script
   * attempting to patch the DOM. The admin panel also posts the same payload via
   * `postMessage`, which hosts can listen for on `window` 'message' events.
   *
   * 'strapiFieldChange' is a public event — host apps depend on this name, so it
   * is intentionally hardcoded rather than read from INTERNAL_EVENTS config.
   * @param {string} field
   * @param {unknown} value
   */
  const forwardBlocksFieldChange = (field, value) => {
    window.dispatchEvent(
      new CustomEvent('strapiFieldChange', {
        detail: { field, value },
      })
    );
  };

  /**
   * @param {Element} element
   * @returns {boolean}
   */
  const isMediaElement = (element) => {
    return element.tagName === 'IMG' || element.tagName === 'VIDEO' || element.tagName === 'AUDIO';
  };

  /**
   * When a media field's mime type changes (e.g. image -> video), we can't
   * swap the rendered DOM tag in place — the host framework (e.g. React)
   * owns the original element and throws on removeChild if we replaceChild
   * it. Instead we leave the original where it is, hide it, and insert our
   * own sibling element of the correct tag. The injection lives outside the
   * host framework's virtual DOM, so reconciliation never touches it.
   *
   * On save the host framework re-renders with the saved data and unmounts
   * the original, leaving our injection orphaned next to its replacement —
   * which is what was producing duplicate previews. The childList observer
   * below uses these maps to drop the injection whenever its associated
   * original is removed.
   *
   * @type {Map<HTMLElement, HTMLElement>}
   */
  const originalToInjection = new Map();
  /** @type {Map<HTMLElement, HTMLElement>} */
  const injectionToOriginal = new Map();

  /**
   * @param {HTMLElement} original
   * @param {HTMLElement} injection
   */
  const trackInjection = (original, injection) => {
    originalToInjection.set(original, injection);
    injectionToOriginal.set(injection, original);
  };

  /**
   * @param {HTMLElement} injection
   */
  const untrackInjection = (injection) => {
    const original = injectionToOriginal.get(injection);
    if (original) originalToInjection.delete(original);
    injectionToOriginal.delete(injection);
  };

  /**
   * When a media field is cleared, the original media element gets hidden and
   * has no bounding box, so the highlight system stops drawing a clickable
   * area for it. That leaves the user no way to re-add media from the preview.
   * We insert a sized placeholder div carrying the original's source attribute
   * so the highlight system keeps tracking the spot. The placeholder is
   * tracked in the same injection maps as a real injection, so the next
   * `setMediaElement` call (when the user picks new media) tears it down and
   * restores/replaces the original element via the existing flow.
   */
  const PLACEHOLDER_ATTRIBUTE = 'data-strapi-media-placeholder';
  /**
   * For a multi-media field, growing the rendered DOM (e.g. 1 image → 2)
   * needs a slot for the new item, but the host framework only re-renders
   * the gallery on save. We synthesize the missing slots by cloning the
   * last rendered item and marking each clone with this attribute so the
   * ghost-sweep below can drop them once the framework eventually re-renders
   * with the saved value.
   */
  const CLONE_ATTRIBUTE = 'data-strapi-media-clone';
  /**
   * Galleries commonly wrap each media element in its own layout cell
   * (e.g. `<div class="grid"><div><img/></div><div><img/></div></div>`),
   * so cloning just the IMG makes the new item stack inside the existing
   * wrapper. We walk up to the closest ancestor whose parent uses a sibling
   * layout (flex/grid) and clone that instead, marking the cloned wrapper
   * so cleanup removes the wrapper rather than leaving an empty cell.
   */
  const CLONE_WRAPPER_ATTRIBUTE = 'data-strapi-media-clone-wrapper';

  /**
   * @param {string} sourceAttr
   * @param {DOMRect} rect
   * @returns {HTMLElement}
   */
  const createMediaPlaceholder = (sourceAttr, rect) => {
    const placeholder = document.createElement('div');
    placeholder.setAttribute(PLACEHOLDER_ATTRIBUTE, '');
    placeholder.setAttribute(SOURCE_ATTRIBUTE, sourceAttr);

    const width = rect.width > 0 ? rect.width : 200;
    const height = rect.height > 0 ? rect.height : 200;
    placeholder.style.cssText = `
      display: inline-block;
      width: ${width}px;
      height: ${height}px;
      background-color: rgba(0, 0, 0, 0.04);
      border: 2px dashed rgba(0, 0, 0, 0.15);
      border-radius: 4px;
      box-sizing: border-box;
      vertical-align: top;
    `;
    return placeholder;
  };

  /**
   * Form values for media fields carry the raw Strapi URL (often relative,
   * e.g. "/uploads/foo.jpg"). The host framework typically renders the
   * original element with an absolute URL (resolved against the Strapi
   * backend, not the iframe origin). If we naively set the relative form
   * value as src, the browser resolves it against the iframe origin and
   * fails to load. Resolve against the original element's existing src
   * origin so the swap targets the same backend.
   *
   * @param {HTMLElement} originalEl
   * @param {string} rawUrl
   * @returns {string}
   */
  const resolveMediaUrl = (originalEl, rawUrl) => {
    if (/^(?:[a-z]+:)?\/\//i.test(rawUrl) || rawUrl.startsWith('data:')) {
      return rawUrl;
    }
    const currentSrc = originalEl.getAttribute('src');
    if (!currentSrc) return rawUrl;
    try {
      const currentUrl = new URL(currentSrc, window.location.href);
      return new URL(rawUrl, currentUrl.origin).href;
    } catch {
      return rawUrl;
    }
  };

  const SAFE_MEDIA_URL_PROTOCOLS = new Set(['http:', 'https:', 'data:']);

  /**
   * Reject dangerous URL schemes before assigning media `src` attributes.
   *
   * @param {string | null | undefined} url
   * @returns {string | null}
   */
  const sanitizeMediaUrl = (url) => {
    if (!url) return null;

    try {
      const parsed = new URL(url, window.location.href);
      if (!SAFE_MEDIA_URL_PROTOCOLS.has(parsed.protocol)) {
        return null;
      }
      return parsed.href;
    } catch {
      return url.startsWith('/') ? url : null;
    }
  };

  /**
   * Extract a recognizable media filename from a URL string. Works for
   * direct backend URLs, relative paths, and proxy URLs that embed the
   * real path in a query parameter (e.g. Next.js's "/_next/image?url=...").
   * Used to detect whether the rendered element already shows the same
   * asset as the form value, so we can skip src updates that would only
   * substitute one URL representation for another.
   *
   * @param {string} raw
   * @returns {string}
   */
  const getMediaFilename = (raw) => {
    if (!raw) return '';
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {}
    const match = decoded.match(
      /([^/?#&=\s]+\.(?:jpg|jpeg|png|gif|webp|avif|svg|mp4|mov|webm|ogg|m4v|mp3|wav|m4a|aac|flac|opus))(?:[?#&]|$)/i
    );
    return match ? match[1].toLowerCase() : '';
  };

  /**
   * Get the field path to use for focusing a media field.
   * - For IMG/VIDEO elements: the path was already normalized (stripped of .url) during stega decoding
   * - For tracked injections (e.g., placeholder divs we insert when media is cleared): the source
   *   attribute was copied from the post-normalization media element, so it's already correct
   * - For non-media elements with model=plugin::upload.file (e.g., caption text): strip the last
   *   segment to focus the parent media field (e.g., "hero.caption" -> "hero")
   *
   * @param {string} sourceAttr
   * @param {Element} element
   * @returns {string}
   */
  const getFieldPathForMedia = (sourceAttr, element) => {
    if (isMediaElement(element) || injectionToOriginal.has(/** @type {HTMLElement} */ (element))) {
      return sourceAttr;
    }

    // For non-media elements, check if it's a media asset field
    const params = new URLSearchParams(sourceAttr);
    if (params.get('model') === 'plugin::upload.file') {
      const elementPath = params.get('path');
      if (elementPath) {
        // Strip the last segment (e.g., "hero.caption" -> "hero")
        const parentPath = elementPath.split('.').slice(0, -1).join('.');
        params.set('path', parentPath);
        return params.toString();
      }
    }

    return sourceAttr;
  };

  /**
   * Resolve the source attribute to use when opening the popover for a clicked
   * element. Blocks markers carry a `fieldPath`; redirect the popover to that
   * field. Falls back to the media-specific normalization for everything else.
   * @param {string} sourceAttr
   * @param {Element} element
   * @returns {string}
   */
  const getFocusPath = (sourceAttr, element) => {
    const params = new URLSearchParams(sourceAttr);
    const fieldPath = params.get('fieldPath');
    if (fieldPath) {
      params.set('path', fieldPath);
      params.delete('fieldPath');
      return params.toString();
    }
    return getFieldPathForMedia(sourceAttr, element);
  };

  /* -----------------------------------------------------------------------------------------------
   * Functionality pieces
   * ---------------------------------------------------------------------------------------------*/

  const setupStegaDOMObserver = async () => {
    if (DISABLE_STEGA_DECODING) {
      return;
    }

    let stegaDecode;
    let stegaClean;

    try {
      // The specifier is a plain external URL. This file is never bundled, so the
      // import is left exactly as written and evaluated natively inside the iframe.
      ({ vercelStegaDecode: stegaDecode, vercelStegaClean: stegaClean } = await import(
        // @ts-ignore it's not a local dependency
        'https://cdn.jsdelivr.net/npm/@vercel/stega@0.1.2/+esm'
      ));
    } catch {
      return;
    }

    // Never touch elements whose text is not rendered content. <script> in particular
    // carries the framework's own payload (Next streams RSC chunks as inline
    // self.__next_f.push([...]) scripts, markers included): cleaning that text corrupts
    // the stream ("Connection closed") or strips markers before it executes, so the
    // client renders clean values while the parsed HTML still has them - a hydration
    // mismatch on every encoded field.
    const NON_RENDERED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

    /**
     * @param {Element} element
     */
    const applyStegaToElement = (element) => {
      if (NON_RENDERED_TAGS.has(element.tagName)) {
        return;
      }
      // Handle img and video tags - check src and alt attributes for stega encoding.
      // The src path handles media fields; the alt path handles blocks image blocks
      // (the url is intentionally not encoded to avoid corrupting the src attribute).
      if (isMediaElement(element)) {
        const src = element.getAttribute('src');
        if (src) {
          try {
            const result = stegaDecode(src);
            if (result && 'strapiSource' in result) {
              // Parse the source and remove .url suffix to point to the media field
              const sourceValue = result.strapiSource;
              const pathMatch = sourceValue.match(/path=([^&]+)/);
              if (pathMatch) {
                const originalPath = pathMatch[1];
                // Remove .url to get the media field path
                const mediaPath = originalPath.replace(/\.url$/, '');
                const newSource = sourceValue.replace(`path=${originalPath}`, `path=${mediaPath}`);
                writeSource(element, newSource);
              }
            }
            // Clean the src attribute so the resource can load
            const cleanedSrc = stegaClean(src);
            if (cleanedSrc !== src) {
              element.setAttribute('src', cleanedSrc);
            }
          } catch (error) {}
        }

        // Blocks image markers are encoded into the alt attribute (not the src).
        // If the alt carries a marker that is not yet superseded by a src-derived one,
        // apply it and clean the visible alt text.
        if (!hasSource(element)) {
          const alt = element.getAttribute('alt');
          if (alt) {
            try {
              const result = stegaDecode(alt);
              if (result && 'strapiSource' in result) {
                writeSource(element, result.strapiSource);
              }
              const cleanedAlt = stegaClean(alt);
              if (cleanedAlt !== alt) {
                element.setAttribute('alt', cleanedAlt);
              }
            } catch (error) {}
          }
        }

        return;
      }

      const directTextNodes = Array.from(element.childNodes).filter(
        (node) => node.nodeType === Node.TEXT_NODE
      );

      const directTextContent = directTextNodes.map((node) => node.textContent || '').join('');

      if (directTextContent) {
        try {
          // TODO: check if we can call split instead of decode+clean
          const result = stegaDecode(directTextContent);
          if (result && 'strapiSource' in result) {
            writeSource(element, result.strapiSource);

            // Leave the text itself alone. The markers are zero-width characters - invisible
            // to the reader - and rewriting the text node diverges the DOM from what the
            // framework rendered, so hydration reports "server rendered text didn't match"
            // and regenerates the tree. Reading the markers is enough to map the element.
          }
        } catch (error) {}
      }
    };

    // Process all existing elements
    const allElements = document.querySelectorAll('*');
    Array.from(allElements).forEach(applyStegaToElement);

    // Create observer for new elements and text changes
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        // Handle added nodes
        if (mutation.type === 'childList') {
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const element = /** @type {Element} */ (node);
              // Process the added element
              applyStegaToElement(element);
              // Process all child elements
              const childElements = element.querySelectorAll('*');
              Array.from(childElements).forEach(applyStegaToElement);
            }
          });
        }

        // Handle text content changes
        if (mutation.type === 'characterData' && mutation.target.parentElement) {
          applyStegaToElement(mutation.target.parentElement);
        }

        // Handle src attribute changes for img/video elements
        if (mutation.type === 'attributes' && mutation.attributeName === 'src') {
          const target = /** @type {Element} */ (mutation.target);
          if (isMediaElement(target)) {
            applyStegaToElement(target);
          }
        }
      });
    });

    observer.observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['src'],
    });

    return observer;
  };

  const createHighlightStyles = () => {
    const styleElement = document.createElement('style');
    styleElement.id = HIGHLIGHT_STYLES_ID;
    styleElement.textContent = `
      .strapi-highlight {
        position: absolute;
        outline: 2px solid transparent;
        pointer-events: auto;
        border-radius: 2px;
        background-color: transparent;
        will-change: transform;
        transition: outline-color 0.1s ease-in-out;
      }

      .strapi-highlight:hover {
        outline-color: ${HIGHLIGHT_HOVER_COLOR} !important;
      }

      .strapi-highlight.strapi-highlight-focused {
        outline-color: ${HIGHLIGHT_ACTIVE_COLOR} !important;
        outline-width: 3px !important;
      }
    `;

    document.head.appendChild(styleElement);
    return styleElement;
  };

  const createOverlaySystem = () => {
    document.getElementById(OVERLAY_ID)?.remove();

    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: 9999;
    `;

    window.document.body.appendChild(overlay);
    return overlay;
  };

  /**
   * @typedef {{ element: HTMLElement | Window; type: keyof HTMLElementEventMap | 'message'; handler: EventListener; }} EventListenerEntry
   * @typedef {EventListenerEntry[]} EventListenersList
   */

  /**
   * Group all elements that share the exact same `data-strapi-source` value
   * under one highlight. This is what makes a multi-media field render as a
   * single bounding box in the preview (and what makes the popover open the
   * multi-media input rather than treating each item as its own field). The
   * grouping is keyed off the source string so other accidental same-source
   * renders (e.g. the title rendered twice) also collapse to one highlight,
   * which matches how the focused state already behaves.
   *
   * @typedef {{ highlight: HTMLElement; elements: Set<HTMLElement>; }} HighlightGroup
   */

  /**
   * @param {HTMLElement} overlay
   */
  const createHighlightManager = (overlay) => {
    /** @type {Map<string, HighlightGroup>} */
    const groups = new Map();
    /** @type {Map<HTMLElement, string>} */
    const elementToGroupKey = new Map();
    /** @type {EventListenersList} */
    const eventListeners = [];
    /** @type {HTMLElement[]} */
    const focusedHighlights = [];
    /** @type {Map<HighlightGroup, number>} */
    const pendingClicks = new Map();
    /** @type {string | null} */
    let focusedField = null;

    /**
     * Blocks fields fully delegate live-typing renders to the host frontend
     * (see forwardBlocksFieldChange) — new or resized block content never gets
     * a stega tag of its own, so the per-element ResizeObserver used for every
     * other field type can't see it. Observing the field's own container
     * instead picks up any size change inside it (new blocks, growing or
     * shrinking text, removed blocks) without requiring each child to be
     * individually tagged. computeGroupRect already reads the container's
     * rect fresh on every call — this only makes sure something re-triggers
     * that read while the user is typing, instead of waiting for the next
     * explicit rescan.
     * @type {Map<string, HTMLElement>}
     */
    const observedContainers = new Map();
    const containerResizeObserver = new ResizeObserver(() => {
      updateAllHighlights();
    });

    /**
     * Block-level HTML tags produced by standard Strapi blocks renderers.
     * Each corresponds to exactly one top-level Slate block in the editor.
     */
    const BLOCK_LEVEL_TAGS = [
      'P',
      'H1',
      'H2',
      'H3',
      'H4',
      'H5',
      'H6',
      'UL',
      'OL',
      'BLOCKQUOTE',
      'PRE',
    ];

    /**
     * Maximum area a candidate blocks container may have, relative to the union
     * of the group's own marked elements. A real field container is only
     * slightly larger than its content (padding, empty trailing blocks). A
     * candidate many times larger is a page-level layout element that merely
     * happens to contain block-level children, and using it would stretch the
     * highlight across unrelated content.
     */
    const MAX_CONTAINER_AREA_RATIO = 6;

    /**
     * Extra height added below a blocks field's marked content so empty trailing
     * blocks (which produce no stega span) stay hoverable and clickable. Always
     * clamped to the field's own bounds — see computeGroupRect.
     */
    const BLOCKS_TRAILING_BUFFER = 80;

    /**
     * Union rect of a group's marked elements, ignoring zero-sized ones.
     * @param {HighlightGroup} group
     * @returns {{ left: number, top: number, width: number, height: number } | null}
     */
    const getGroupUnionRect = (group) => {
      let minLeft = Infinity;
      let minTop = Infinity;
      let maxRight = -Infinity;
      let maxBottom = -Infinity;
      let any = false;
      group.elements.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        any = true;
        if (r.left < minLeft) minLeft = r.left;
        if (r.top < minTop) minTop = r.top;
        if (r.right > maxRight) maxRight = r.right;
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      });
      if (!any) return null;
      return { left: minLeft, top: minTop, width: maxRight - minLeft, height: maxBottom - minTop };
    };

    /**
     * Find the DOM element that wraps the entire rendered output of a blocks
     * field — the direct parent of all top-level block elements (`<p>`, `<h1>`,
     * etc.). Used to derive a tight, always-current bounding rect for the
     * highlight, including empty blocks and container padding that stega spans
     * cannot cover.
     *
     * Strategy: walk up from the first stega span until we find an element
     * whose direct children include at least one block-level element. This
     * mirrors the fallback in findBlockIndex and handles all DOM shapes
     * correctly — including lists where NCA would land on <li> (not the
     * container) and single-span groups where there is no useful NCA.
     *
     * The block-level-tag test alone is not sufficient: a blocks field whose
     * blocks produce no block-level tags (e.g. a field containing only an
     * image, which renders as <img>) has no matching ancestor inside the field,
     * so the walk escapes into page layout and matches an unrelated container.
     * That stretched the highlight over the whole page and — because highlights
     * sit on top and swallow clicks — made the rest of the preview unclickable.
     * We therefore reject candidates whose area dwarfs the group's own content.
     *
     * @param {HighlightGroup} group
     * @returns {HTMLElement | null}
     */
    const findBlocksContainer = (group) => {
      const firstEl = group.elements.values().next().value;
      if (!firstEl) return null;

      const union = getGroupUnionRect(group);
      const unionArea = union ? union.width * union.height : 0;

      let el = firstEl.parentElement;
      while (el && el !== document.body && el !== document.documentElement) {
        // Skip list elements — <li> can have a nested <ul>/<ol> as a direct child, and
        // @strapi/blocks-react-renderer places nested lists directly inside <ul>/<ol>
        // (not wrapped in a <li>), so list containers also satisfy the block-level check
        // while being blocks themselves, not the field container.
        if (
          el.tagName !== 'LI' &&
          el.tagName !== 'UL' &&
          el.tagName !== 'OL' &&
          Array.from(el.children).some((c) => BLOCK_LEVEL_TAGS.includes(c.tagName))
        ) {
          const r = el.getBoundingClientRect();
          const area = r.width * r.height;
          // Accept only a container that stays proportionate to the field's own
          // content. Bail out entirely rather than climbing further: everything
          // above an over-large candidate is even larger.
          if (unionArea > 0 && area > unionArea * MAX_CONTAINER_AREA_RATIO) {
            return null;
          }
          return el;
        }
        el = el.parentElement;
      }
      return null;
    };

    /**
     * Resolves the trusted container for a blocks field's group, preferring a
     * still-attached, already-observed container over re-running the
     * ratio-guarded discovery walk.
     *
     * findBlocksContainer's area guard only needs to protect *first*
     * discovery (telling a real field container apart from an unrelated
     * page-level ancestor we escaped into, e.g. an image-only field with no
     * block-level tags of its own). Once a container has been established for
     * a groupKey, live edits inside it (e.g. typing a new, unmarked image
     * block into a field whose only marked content is a short paragraph) can
     * legitimately dwarf the originally-marked content — re-running the guard
     * on every redraw would then reject the same, still-correct container and
     * collapse the highlight down to a too-small fallback box. The container
     * element itself doesn't change across those edits (the host re-renders
     * its children, not the field's own wrapper), so trusting it is safe as
     * long as it's still in the document.
     * @param {string} groupKey
     * @param {HighlightGroup} group
     * @returns {HTMLElement | null}
     */
    const getBlocksContainer = (groupKey, group) => {
      const cached = observedContainers.get(groupKey);
      if (cached && document.contains(cached)) {
        return cached;
      }
      return findBlocksContainer(group);
    };

    /**
     * Keeps a blocks group's container under observation as its membership
     * changes. Safe to call every time an element joins the group — re-finding
     * and re-observing the same container is a no-op; it only does real work
     * when the container genuinely changes or disappears (e.g. an image-only
     * field where findBlocksContainer's area guard rejects every candidate).
     * @param {string} groupKey
     * @param {HighlightGroup} group
     */
    const syncContainerObservation = (groupKey, group) => {
      const firstEl = group.elements.values().next().value;
      const sourceAttr = readSource(firstEl);
      const isBlocksField = !!sourceAttr && new URLSearchParams(sourceAttr).has('fieldPath');
      if (!isBlocksField) return;

      const container = getBlocksContainer(groupKey, group);
      const previousContainer = observedContainers.get(groupKey);
      if (container === previousContainer) return;

      if (previousContainer) {
        containerResizeObserver.unobserve(previousContainer);
      }
      if (container) {
        containerResizeObserver.observe(container);
        observedContainers.set(groupKey, container);
      } else {
        observedContainers.delete(groupKey);
      }
    };

    /**
     * Find the 0-based index of the Slate block that was clicked in a blocks
     * field. We cannot use `group.elements.indexOf(anchor)` because
     * `group.elements` has one entry per stega text-span, not one per block —
     * formatted text (bold, italic…) produces multiple spans per block, so an
     * element-list index is not the same as the Slate block index.
     *
     * Uses the same trusted-container resolution as computeGroupRect
     * (getBlocksContainer) rather than its own walk-up-with-area-guard, so
     * that double-clicking a legitimately marked block next to a large
     * unmarked one (e.g. an image typed in next to a short paragraph) doesn't
     * spuriously fail the guard and lose the block index.
     * @param {HTMLElement} anchor - stega span that was clicked
     * @param {string} groupKey
     * @param {HighlightGroup} group
     * @returns {number} 0-based block index, or -1 if it cannot be determined
     */
    const findBlockIndex = (anchor, groupKey, group) => {
      const fieldContainer = getBlocksContainer(groupKey, group);
      if (!fieldContainer) return -1;

      // Walk up from anchor to its direct-child-of-container ancestor
      let blockEl = anchor;
      while (blockEl.parentElement && blockEl.parentElement !== fieldContainer) {
        blockEl = /** @type {HTMLElement} */ (blockEl.parentElement);
      }
      if (blockEl.parentElement !== fieldContainer) return -1;

      // Use the full children list (not just block-level tags) so that every
      // Slate block maps to its correct DOM position. Empty paragraphs render
      // as <br> and images may render as <img> or custom elements — filtering
      // by tag name would make the index drift whenever one of these appears
      // before the clicked block.
      return Array.from(fieldContainer.children).indexOf(blockEl);
    };

    /**
     * @param {HighlightGroup} group
     * @param {string} groupKey
     */
    const computeGroupRect = (group, groupKey) => {
      if (group.elements.size === 0) return null;

      // For blocks fields (identified by fieldPath in the source attribute),
      // derive the highlight from the field container's bounding rect so that
      // empty blocks and container padding are always included — a fixed pixel
      // buffer on the span union is too brittle when content grows or shrinks.
      const firstEl = group.elements.values().next().value;
      const firstSourceAttr = readSource(firstEl);
      const isBlocksField =
        !!firstSourceAttr && new URLSearchParams(firstSourceAttr).has('fieldPath');

      if (isBlocksField) {
        const container = getBlocksContainer(groupKey, group);
        if (container) {
          const r = container.getBoundingClientRect();
          if (r.width > 0 || r.height > 0) {
            return { left: r.left, top: r.top, width: r.width, height: r.height };
          }
        }
      }

      // Non-blocks fields (and blocks fallback): union of all non-zero span rects.
      // For blocks fields add a buffer so that empty trailing blocks are still
      // clickable even when they produce no stega spans.
      let minLeft = Infinity;
      let minTop = Infinity;
      let maxRight = -Infinity;
      let maxBottom = -Infinity;
      let any = false;
      group.elements.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        any = true;
        if (r.left < minLeft) minLeft = r.left;
        if (r.top < minTop) minTop = r.top;
        if (r.right > maxRight) maxRight = r.right;
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      });
      if (!any) return null;

      let bottom = maxBottom;
      if (isBlocksField) {
        // The buffer keeps empty trailing blocks clickable, but it must not spill
        // past the field itself — otherwise it covers whatever the host renders
        // below (e.g. the next field's label) and swallows its clicks.
        //
        // Clamp it to the field's own extent: walk up while each ancestor still
        // starts at the marked content's top edge. Such an ancestor wraps only
        // this field, so its bottom includes trailing blocks (which carry no
        // stega span) while stopping short of sibling content. The first
        // ancestor that starts higher up belongs to the surrounding layout.
        const limit = maxBottom + BLOCKS_TRAILING_BUFFER;
        let fieldBottom = maxBottom;
        const firstElement = /** @type {HTMLElement} */ (firstEl);
        let el = firstElement?.parentElement;
        while (el && el !== document.body && el !== document.documentElement) {
          const r = el.getBoundingClientRect();
          if (r.height === 0 || r.top < minTop - 1) break;
          if (r.bottom > fieldBottom) fieldBottom = r.bottom;
          el = el.parentElement;
        }
        bottom = Math.min(limit, Math.max(maxBottom, fieldBottom));
      }

      return {
        left: minLeft,
        top: minTop,
        width: maxRight - minLeft,
        height: bottom - minTop,
      };
    };

    /**
     * @param {HighlightGroup} group
     * @param {string} groupKey
     */
    const drawGroup = (group, groupKey) => {
      const rect = computeGroupRect(group, groupKey);
      if (!rect) {
        group.highlight.style.display = 'none';
        return;
      }
      group.highlight.style.display = '';
      group.highlight.style.width = `${rect.width + HIGHLIGHT_PADDING * 2}px`;
      group.highlight.style.height = `${rect.height + HIGHLIGHT_PADDING * 2}px`;
      group.highlight.style.transform = `translate(${rect.left - HIGHLIGHT_PADDING}px, ${rect.top - HIGHLIGHT_PADDING}px)`;
    };

    const updateAllHighlights = () => {
      groups.forEach((group, groupKey) => drawGroup(group, groupKey));
    };

    /**
     * Pick the underlying source element under the pointer so single-click
     * redispatch hits the specific item the user clicked, even when the group
     * highlight covers several elements (multi-media gallery).
     * When no element rect contains the point (e.g. click in empty space within
     * a blocks field, or on an unmarked node like a code block or an image with
     * no alt text), falls back to the nearest element by distance to rect.
     *
     * `exact` tells callers whether the returned element actually contains the
     * point or is just the nearest fallback — the blocks double-click handler
     * needs this to avoid deriving a Slate block index from an element the user
     * didn't actually click on.
     *
     * @param {HighlightGroup} group
     * @param {number} x
     * @param {number} y
     * @returns {{ element: HTMLElement | null, exact: boolean }}
     */
    const pickElementAtPoint = (group, x, y) => {
      for (const el of group.elements) {
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
          return { element: el, exact: true };
        }
      }
      // No exact hit — find the nearest element by squared distance to its rect.
      let nearest = null;
      let minDist = Infinity;
      for (const el of group.elements) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const dx = Math.max(r.left - x, 0, x - r.right);
        const dy = Math.max(r.top - y, 0, y - r.bottom);
        const dist = dx * dx + dy * dy;
        if (dist < minDist) {
          minDist = dist;
          nearest = el;
        }
      }
      return { element: nearest ?? group.elements.values().next().value ?? null, exact: false };
    };

    /**
     * @param {string} groupKey
     * @returns {HighlightGroup}
     */
    const createGroup = (groupKey) => {
      const highlight = document.createElement('div');
      highlight.className = 'strapi-highlight';
      /** @type {HighlightGroup} */
      const group = { highlight, elements: new Set() };

      /**
       * @param {MouseEvent} event
       */
      const clickHandler = (event) => {
        if (/** @type {any} */ (event).__strapi_redispatched) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        // Notify admin immediately so it can close any open popover.
        // (highlights call stopPropagation so the document-level listener below won't fire)
        sendMessage(INTERNAL_EVENTS.STRAPI_IFRAME_CLICK, null);

        const existingTimeout = pendingClicks.get(group);
        if (existingTimeout) {
          window.clearTimeout(existingTimeout);
          pendingClicks.delete(group);
        }

        const timeout = window.setTimeout(() => {
          pendingClicks.delete(group);

          sendMessage(INTERNAL_EVENTS.STRAPI_FIELD_SINGLE_CLICK_HINT, null);

          // Pick the specific underlying element under the pointer so the
          // redispatched click targets the right item in a multi-element group
          const { element: underlying } = pickElementAtPoint(group, event.clientX, event.clientY);
          if (!underlying) return;

          /** @type {HTMLElement} */
          let targetElement = underlying;
          if (isMediaElement(underlying)) {
            let parent = underlying.parentElement;
            while (parent) {
              if (
                parent.tagName === 'A' ||
                parent.tagName === 'BUTTON' ||
                parent.hasAttribute('onclick') ||
                parent.getAttribute('role') === 'button' ||
                parent.getAttribute('role') === 'link'
              ) {
                targetElement = parent;
                break;
              }
              parent = parent.parentElement;
            }
          }

          const newEvent = new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            view: window,
            detail: 1,
            button: event.button,
            buttons: event.buttons,
            clientX: event.clientX,
            clientY: event.clientY,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            metaKey: event.metaKey,
          });
          /** @type {any} */ (newEvent).__strapi_redispatched = true;
          targetElement.dispatchEvent(newEvent);
        }, DOUBLE_CLICK_TIMEOUT);

        pendingClicks.set(group, timeout);
      };

      /**
       * @param {MouseEvent} event
       */
      const doubleClickHandler = (event) => {
        event.preventDefault();
        event.stopPropagation();

        const existingTimeout = pendingClicks.get(group);
        if (existingTimeout) {
          clearTimeout(existingTimeout);
          pendingClicks.delete(group);
        }

        const { element: anchor, exact } = pickElementAtPoint(group, event.clientX, event.clientY);
        if (!anchor) return;
        const sourceAttribute = readSource(anchor);
        if (!sourceAttribute) return;
        const path = getFocusPath(sourceAttribute, anchor);
        // For blocks fields, use the specific clicked element's rect so the
        // popover opens adjacent to the clicked block, not the entire field.
        // If the stega element is zero-width (empty block with only invisible
        // chars), walk up to the nearest block-level ancestor that has a real
        // width so the popover isn't anchored to a point at the far edge of a line.
        const isBlocksField = new URLSearchParams(sourceAttribute).has('fieldPath');
        let rect;
        if (isBlocksField) {
          let anchorRect = anchor.getBoundingClientRect();
          if (anchorRect.width <= 5) {
            let el = anchor.parentElement;
            while (el && el !== document.documentElement) {
              const r = el.getBoundingClientRect();
              if (r.width > 5) {
                anchorRect = r;
                break;
              }
              el = el.parentElement;
            }
          }
          rect = anchorRect;
        } else {
          rect = computeGroupRect(group, groupKey);
        }
        if (!rect) return;
        let blockIndex = -1;
        if (isBlocksField) {
          if (exact) {
            blockIndex = findBlockIndex(anchor, groupKey, group);
          } else {
            // No exact hit on a marked element — resolve the real clicked
            // element's own position instead of guessing from the fallback
            // anchor above (nearest marked sibling), which is only reliable
            // for "which field", not "which block". findBlockIndex only
            // needs a genuine DOM descendant of the field container, not a
            // marked one, so this works whether the element is unmarked
            // because it's not yet saved (live-typed content) or unmarked by
            // design (code blocks, alt-less images) — no stega marker needed
            // either way.
            // elementsFromPoint (not elementFromPoint) skips past the
            // highlight overlay itself, which is what actually received this
            // dblclick and would otherwise be the only hit at this point.
            const clickedElement = document
              .elementsFromPoint(event.clientX, event.clientY)
              .find((el) => !overlay.contains(el));
            if (clickedElement) {
              blockIndex = findBlockIndex(
                /** @type {HTMLElement} */ (clickedElement),
                groupKey,
                group
              );
            }
          }
        }
        sendMessage(INTERNAL_EVENTS.STRAPI_FIELD_FOCUS_INTENT, {
          path,
          position: {
            top: rect.top,
            left: rect.left,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
            width: rect.width,
            height: rect.height,
          },
          blockIndex: blockIndex >= 0 ? blockIndex : null,
        });
      };

      /**
       * @param {MouseEvent} event
       */
      const mouseDownHandler = (event) => {
        if (event.detail >= 2) {
          event.preventDefault();
        }
      };

      highlight.addEventListener('click', clickHandler);
      highlight.addEventListener('dblclick', doubleClickHandler);
      highlight.addEventListener('mousedown', mouseDownHandler);

      eventListeners.push(
        { element: highlight, type: 'click', handler: /** @type {EventListener} */ (clickHandler) },
        {
          element: highlight,
          type: 'dblclick',
          handler: /** @type {EventListener} */ (doubleClickHandler),
        },
        {
          element: highlight,
          type: 'mousedown',
          handler: /** @type {EventListener} */ (mouseDownHandler),
        }
      );

      overlay.appendChild(highlight);
      groups.set(groupKey, group);
      return group;
    };

    /**
     * @param {string} groupKey
     * @param {HighlightGroup} group
     */
    const destroyGroup = (groupKey, group) => {
      const observedContainer = observedContainers.get(groupKey);
      if (observedContainer) {
        containerResizeObserver.unobserve(observedContainer);
        observedContainers.delete(groupKey);
      }

      const pendingTimeout = pendingClicks.get(group);
      if (pendingTimeout) {
        window.clearTimeout(pendingTimeout);
        pendingClicks.delete(group);
      }

      const focusedIndex = focusedHighlights.indexOf(group.highlight);
      if (focusedIndex !== -1) {
        focusedHighlights.splice(focusedIndex, 1);
      }

      group.highlight.remove();

      const listenersToRemove = eventListeners.filter(
        (listener) => listener.element === group.highlight
      );
      listenersToRemove.forEach(({ element, type, handler }) => {
        element.removeEventListener(type, handler);
      });
      eventListeners.splice(
        0,
        eventListeners.length,
        ...eventListeners.filter((listener) => listener.element !== group.highlight)
      );

      groups.delete(groupKey);
    };

    /**
     * @param {HTMLElement} element
     */
    const createHighlightForElement = (element) => {
      if (elementToGroupKey.has(element)) {
        return;
      }
      const sourceAttr = readSource(element);
      if (!sourceAttr) return;
      const groupKey = deriveGroupKey(sourceAttr);

      let group = groups.get(groupKey);

      // When a framework-rendered media element joins a group that still
      // holds stale ghosts from a previous clear (a standalone placeholder,
      // our injection paired with a hidden placeholder, or a clone we
      // synthesized to give an added array item a slot), sweep the ghosts
      // so we don't end up with two visible elements stacked on top of
      // each other after a save commits a real value.
      if (
        group &&
        isMediaElement(element) &&
        !injectionToOriginal.has(element) &&
        !element.hasAttribute(CLONE_ATTRIBUTE)
      ) {
        /** @type {HTMLElement[]} */
        const ghostInjections = [];
        /** @type {HTMLElement[]} */
        const ghostPlaceholders = [];
        /** @type {HTMLElement[]} */
        const ghostClones = [];
        group.elements.forEach((el) => {
          if (injectionToOriginal.has(el)) {
            ghostInjections.push(el);
          } else if (el.hasAttribute(CLONE_ATTRIBUTE)) {
            ghostClones.push(el);
          } else if (el.hasAttribute(PLACEHOLDER_ATTRIBUTE)) {
            ghostPlaceholders.push(el);
          }
        });
        ghostInjections.forEach((injection) => {
          const orig = injectionToOriginal.get(injection);
          untrackInjection(injection);
          if (orig?.hasAttribute(CLONE_ATTRIBUTE)) {
            // Tag-swap injection of a clone (e.g. user added a video as
            // the new item, swapping our cloned IMG for a VIDEO). Remove
            // the wrapper so we don't leave an empty layout cell behind.
            const wrapper = /** @type {HTMLElement | null} */ (
              orig.closest(`[${CLONE_WRAPPER_ATTRIBUTE}]`)
            );
            (wrapper ?? orig).remove();
          } else if (orig?.hasAttribute(PLACEHOLDER_ATTRIBUTE)) {
            orig.remove();
          }
          group?.elements.delete(injection);
          elementToGroupKey.delete(injection);
          injection.remove();
        });
        ghostPlaceholders.forEach((placeholder) => {
          group?.elements.delete(placeholder);
          elementToGroupKey.delete(placeholder);
          placeholder.remove();
        });
        // Remove the wrapper if we cloned an ancestor for layout — falling
        // back to the clone itself when it's its own root. Removing via
        // .remove() also triggers the mutation observer's removedNodes
        // branch, which untracks any injection paired with descendants.
        ghostClones.forEach((clone) => {
          group?.elements.delete(clone);
          elementToGroupKey.delete(clone);
          const wrapper = /** @type {HTMLElement | null} */ (
            clone.closest(`[${CLONE_WRAPPER_ATTRIBUTE}]`)
          );
          (wrapper ?? clone).remove();
        });
      }

      if (!group) {
        group = createGroup(groupKey);
      }
      group.elements.add(element);
      elementToGroupKey.set(element, groupKey);
      drawGroup(group, groupKey);
      syncContainerObservation(groupKey, group);
    };

    /**
     * @param {Element} element
     */
    const removeHighlightForElement = (element) => {
      const groupKey = elementToGroupKey.get(/** @type {HTMLElement} */ (element));
      if (!groupKey) return;
      const group = groups.get(groupKey);
      if (!group) return;

      group.elements.delete(/** @type {HTMLElement} */ (element));
      elementToGroupKey.delete(/** @type {HTMLElement} */ (element));

      if (group.elements.size === 0) {
        destroyGroup(groupKey, group);
      } else {
        drawGroup(group, groupKey);
      }
    };

    /**
     * Resolve groups whose elements match a focused field path. We delegate
     * to `getElementsByPath` so this preserves the same loose substring match
     * the highlight system has always used (e.g. focusing `hero` matches
     * `hero.caption` too).
     *
     * @param {string} path
     * @returns {HighlightGroup[]}
     */
    const findGroupForPath = (path) => {
      /** @type {Set<HighlightGroup>} */
      const matched = new Set();
      getElementsByPath(path).forEach((el) => {
        const key = elementToGroupKey.get(/** @type {HTMLElement} */ (el));
        if (!key) return;
        const group = groups.get(key);
        if (group) matched.add(group);
      });
      return Array.from(matched);
    };

    // Process all existing elements with source attributes
    const initialElements = allSourcedElements();
    Array.from(initialElements).forEach((element) => {
      if (element instanceof HTMLElement) {
        createHighlightForElement(element);
      }
    });

    /**
     * Reconcile tracked elements with the current DOM. Removes any elements
     * that are no longer mounted, registers any new ones, and redraws all
     * highlights. Called after the editor popover closes to correct staleness
     * from live-preview updates that changed the field's rendered height.
     */
    const rescan = () => {
      // Prune elements that were removed from the DOM while the popover was open
      for (const element of [...elementToGroupKey.keys()]) {
        if (!document.contains(element)) {
          removeHighlightForElement(element);
        }
      }
      // Register any elements that appeared during editing
      allSourcedElements().forEach((element) => {
        if (element instanceof HTMLElement) {
          createHighlightForElement(element); // no-op for already-tracked elements
        }
      });
      updateAllHighlights();
    };

    return {
      get elements() {
        return Array.from(elementToGroupKey.keys());
      },
      get groups() {
        return Array.from(groups.values());
      },
      updateAllHighlights,
      rescan,
      eventListeners,
      focusedHighlights,
      createHighlightForElement,
      removeHighlightForElement,
      findGroupForPath,
      /** @param {string | null} field */
      setFocusedField: (field) => {
        focusedField = field;
      },
      getFocusedField: () => focusedField,
      clearAllPendingClicks: () => {
        pendingClicks.forEach((timeout) => clearTimeout(timeout));
        pendingClicks.clear();
      },
      disconnectContainerObserver: () => {
        containerResizeObserver.disconnect();
      },
    };
  };

  /**
   * @typedef {ReturnType<typeof createHighlightManager>} HighlightManager
   */

  /**
   * We need to track scroll in all the element parents in order to keep the highlight position
   * in sync with the element position. Listening to window scroll is not enough because the
   * element can be inside one or more scrollable containers.
   *
   * @param {HighlightManager} highlightManager
   */
  const setupScrollManagement = (highlightManager) => {
    const updateOnScroll = () => {
      highlightManager.updateAllHighlights();
    };

    /** @type {Set<Element | Window>} */
    const scrollableElements = new Set();
    scrollableElements.add(window);

    // Find all scrollable ancestors for all tracked elements and set up scroll listeners
    highlightManager.elements.forEach((element) => {
      let parent = element.parentElement;
      while (parent) {
        const computedStyle = window.getComputedStyle(parent);
        const overflow = computedStyle.overflow + computedStyle.overflowX + computedStyle.overflowY;

        if (overflow.includes('scroll') || overflow.includes('auto')) {
          scrollableElements.add(parent);
        }

        parent = parent.parentElement;
      }
    });

    // Add scroll listeners to all scrollable elements
    scrollableElements.forEach((element) => {
      if (element === window) {
        window.addEventListener('scroll', updateOnScroll);
        window.addEventListener('resize', updateOnScroll);
      } else {
        element.addEventListener('scroll', updateOnScroll);
      }
    });

    const cleanup = () => {
      scrollableElements.forEach((element) => {
        if (element === window) {
          window.removeEventListener('scroll', updateOnScroll);
          window.removeEventListener('resize', updateOnScroll);
        } else {
          /** @type {Element} */ (element).removeEventListener('scroll', updateOnScroll);
        }
      });
    };

    return { cleanup };
  };

  /**
   * @param {HighlightManager} highlightManager
   * @param {MutationObserver | undefined} stegaObserver
   */
  const setupObservers = (highlightManager, stegaObserver) => {
    const resizeObserver = new ResizeObserver(() => {
      highlightManager.updateAllHighlights();
    });

    /**
     * @param {Element} element
     */
    const observeElementForResize = (element) => {
      resizeObserver.observe(element);
    };

    // Observe existing elements
    highlightManager.elements.forEach(observeElementForResize);
    resizeObserver.observe(document.documentElement);

    /**
     * @param {Element} element
     */
    const syncSourceChange = (element) => {
      const target = /** @type {HTMLElement} */ (element);
      if (hasSource(target)) {
        highlightManager.removeHighlightForElement(target);
        highlightManager.createHighlightForElement(target);
        observeElementForResize(target);
      } else {
        highlightManager.removeHighlightForElement(target);
      }
    };
    sourceChangeHandler = syncSourceChange;

    // Create highlight observer to watch for new elements with source attributes
    const highlightObserver = new MutationObserver((mutations) => {
      // Every sourced element on the page, read once for the whole batch and only if an element was
      // added: reading it per added node made a large re-render cost added nodes x sourced elements.
      /** @type {Element[] | null} */
      let sourcedInBatch = null;
      const sourcedNow = () => {
        if (!sourcedInBatch) sourcedInBatch = allSourcedElements();
        return sourcedInBatch;
      };

      mutations.forEach((mutation) => {
        if (mutation.type === 'attributes' && mutation.attributeName === SOURCE_ATTRIBUTE) {
          syncSourceChange(/** @type {Element} */ (mutation.target));
        }

        if (mutation.type === 'childList') {
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const element = /** @type {Element} */ (node);
              // Check if the added element has source attribute
              if (hasSource(element) && element instanceof HTMLElement) {
                highlightManager.createHighlightForElement(element);
                observeElementForResize(element);
              }
              // Check all child elements for source attributes
              const elementsWithSource = sourcedNow().filter(
                (sourced) => sourced !== element && element.contains(sourced)
              );
              elementsWithSource.forEach((childElement) => {
                if (childElement instanceof HTMLElement) {
                  highlightManager.createHighlightForElement(childElement);
                  observeElementForResize(childElement);
                }
              });
            }
          });

          mutation.removedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const element = /** @type {Element} */ (node);
              highlightManager.removeHighlightForElement(element);
              // The removed subtree is already detached, so walk the tracked elements:
              // the page's sourced elements only include ones still attached.
              highlightManager.elements
                .filter((tracked) => element.contains(tracked))
                .forEach((childElement) => {
                  highlightManager.removeHighlightForElement(childElement);
                });

              // If a tracked media original (or its ancestor) was removed —
              // typically when the host framework re-renders after save and
              // unmounts the previous element — drop our matching injection
              // so we don't end up with duplicate previews next to the new one.
              // This applies to placeholders too: once the framework owns
              // the layout for a cleared field (and likely renders its own
              // empty state), our placeholder would just stack next to it.
              originalToInjection.forEach((injection, original) => {
                if (element === original || element.contains(original)) {
                  untrackInjection(injection);
                  injection.remove();
                } else if (element === injection || element.contains(injection)) {
                  // Our injection itself was removed (e.g. parent unmounted)
                  untrackInjection(injection);
                }
              });
            }
          });
        }
      });
    });

    highlightObserver.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [SOURCE_ATTRIBUTE],
    });

    return {
      resizeObserver,
      highlightObserver,
      stegaObserver,
    };
  };

  /**
   * @param {HighlightManager} highlightManager
   */
  const setupEventHandlers = (highlightManager) => {
    /**
     * @param {HTMLElement} el
     * @param {string | null} url
     * @param {string} [mime]
     */
    const setMediaElement = (el, url, mime) => {
      const original = injectionToOriginal.get(el) ?? el;
      const injection = originalToInjection.get(original) ?? null;

      const removeInjection = () => {
        if (!injection) return;
        // Move the source attribute back to the original so highlights track it again
        const sourceAttr = readSource(injection);
        if (sourceAttr) writeSource(original, sourceAttr);
        untrackInjection(injection);
        injection.remove();
      };

      if (!url) {
        // Capture rect from whatever's currently visible before any DOM
        // changes, so the placeholder can be sized to match.
        const visibleEl = injection ?? original;
        const rect = visibleEl.getBoundingClientRect();

        // removeInjection moves the source attr back to original, so we read
        // it after.
        removeInjection();

        const sourceAttr = readSource(original);
        if (!sourceAttr) {
          original.style.display = 'none';
          return;
        }

        // Hide the host-framework-managed original. We deliberately keep
        // its `src` attribute around so `resolveMediaUrl` can still derive
        // the backend origin when the user later picks a new media file
        // with a relative URL.
        original.style.display = 'none';

        // Move the source attr onto a placeholder div so the highlight
        // system keeps tracking the spot and the user can click to re-add
        // media.
        clearSource(original);
        const placeholder = createMediaPlaceholder(sourceAttr, rect);
        original.parentNode?.insertBefore(placeholder, original.nextSibling);
        trackInjection(original, placeholder);
        return;
      }

      const desiredTag = mime?.startsWith('image/')
        ? 'IMG'
        : mime?.startsWith('video/')
          ? 'VIDEO'
          : mime?.startsWith('audio/')
            ? 'AUDIO'
            : null;

      // If the rendered element already shows the same media file as the
      // form value, do nothing. Compare by filename so we're agnostic to
      // URL representation — the host framework may have rendered a proxy
      // URL (e.g. Next.js's "/_next/image?url=...") that wouldn't match a
      // raw form-value URL string-wise but resolves to the same asset.
      const active = injection ?? original;
      const newFilename = getMediaFilename(url);
      const currentFilename = getMediaFilename(active.getAttribute('src') ?? '');
      const tagAlreadyMatches = !desiredTag || active.tagName === desiredTag;
      if (tagAlreadyMatches && newFilename && newFilename === currentFilename) {
        active.style.display = '';
        return;
      }

      // Resolve relative form-value URLs against the existing src's origin
      // so the swap targets the Strapi backend, not the iframe origin.
      const resolvedUrl = resolveMediaUrl(original, url);
      const safeUrl = sanitizeMediaUrl(resolvedUrl);
      if (!safeUrl) {
        return;
      }

      // No mime info — fall back to updating whatever's active
      if (!desiredTag) {
        if (active.getAttribute('src') !== safeUrl) {
          active.setAttribute('src', safeUrl);
        }
        active.style.display = '';
        return;
      }

      // Original's tag matches: restore it (removing any previous injection)
      if (original.tagName === desiredTag) {
        removeInjection();
        if (original.getAttribute('src') !== safeUrl) {
          original.setAttribute('src', safeUrl);
        }
        original.style.display = '';
        return;
      }

      // Existing injection of the right tag: just update its src
      if (injection && injection.tagName === desiredTag) {
        if (injection.getAttribute('src') !== safeUrl) {
          injection.setAttribute('src', safeUrl);
        }
        return;
      }

      // Need a fresh injection of the correct tag
      removeInjection();

      const newInjection = /** @type {HTMLElement} */ (document.createElement(desiredTag));
      // Mirror the original's attributes so styling/classes carry over.
      // Skip src/srcset — those carry the *previous* media's URL and would
      // make the new element try to load it (a video element fed an image
      // URL renders a permanent "No supported format" error). We set src
      // explicitly below.
      // For audio, skip visual-sizing attributes too — image/video classes
      // (e.g. aspect-square, h-96) don't suit a horizontal audio control
      // and produce a giant empty box around the player.
      const isAudio = desiredTag === 'AUDIO';
      const skipForAudio = new Set(['class', 'style', 'width', 'height']);
      Array.from(original.attributes).forEach((attr) => {
        if (attr.name === 'id' || attr.name === 'src' || attr.name === 'srcset') return;
        if (isAudio && skipForAudio.has(attr.name)) return;
        newInjection.setAttribute(attr.name, attr.value);
      });
      newInjection.setAttribute('src', safeUrl);
      if (desiredTag === 'VIDEO' || desiredTag === 'AUDIO') {
        newInjection.setAttribute('controls', '');
      }
      if (!isAudio) {
        newInjection.style.cssText = original.style.cssText;
      }
      newInjection.style.display = '';

      // The attribute copy above only carries a source the frontend rendered itself
      const originalSource = readSource(original);
      if (originalSource && !newInjection.hasAttribute(SOURCE_ATTRIBUTE)) {
        writeSource(newInjection, originalSource);
      }

      // Hide the host-framework-managed original and let highlights track our injection
      original.style.display = 'none';
      clearSource(original);
      original.parentNode?.insertBefore(newInjection, original.nextSibling);
      trackInjection(original, newInjection);
    };

    /**
     * @param {MessageEvent} event
     */
    const handleMessage = (event) => {
      if (!event.data?.type) return;
      if (event.source !== window.parent || event.origin !== parentOrigin) return;

      // The user typed in an input, reflect the change in the preview.
      // 'strapiFieldChange' is a public event name — host apps also depend on it.
      if (event.data.type === 'strapiFieldChange') {
        const { field, value, type } = event.data.payload;
        if (!field) return;

        // Blocks fields are identified by the `type` key in the payload (set by
        // usePreviewInputManager). isBlocksValue is a fallback for any value that
        // looks like a blocks AST without an explicit type. Both paths delegate to
        // the host frontend so that null/[] clears are forwarded correctly instead
        // of falling through to DOM text patching.
        // Rendered markdown spans many elements, so raw-text patching would duplicate it.
        if (type === 'blocks' || type === 'richtext' || isBlocksValue(value)) {
          forwardBlocksFieldChange(field, value);
          return;
        }

        const matchedElements = /** @type {HTMLElement[]} */ (
          Array.from(getElementsByPath(field)).filter((el) => el instanceof HTMLElement)
        );

        // A cleared media field is represented by a placeholder div sitting
        // where the (hidden or unmounted) original used to be. Treat it like
        // a media element here so the next change routes through
        // setMediaElement and tears the placeholder down. Standalone
        // placeholders (those whose original was unmounted by the host
        // framework after save) are not in the injection maps but still
        // need to be matchable.
        /**
         * @param {Element} el
         */
        const isMediaTarget = (el) =>
          isMediaElement(el) ||
          injectionToOriginal.has(/** @type {HTMLElement} */ (el)) ||
          el.hasAttribute(PLACEHOLDER_ATTRIBUTE);

        // Multi-media field: value is an array of media items. After the
        // server change, every item shares `path=<field>`, so we map array
        // items to media elements in DOM order. Removing items reuses
        // existing elements (extras get cleared into placeholders); adding
        // items synthesizes new slots by cloning the last rendered element,
        // since the host framework only re-renders the gallery on save.
        if (Array.isArray(value)) {
          const mediaEls = matchedElements.filter(isMediaTarget);
          if (mediaEls.length > 0 && mediaEls.length < value.length) {
            const lastEl = mediaEls[mediaEls.length - 1];
            // Walk up until we reach an ancestor whose parent lays out
            // children as siblings (flex/grid). Record indices so we can
            // re-find the media element inside each cloned wrapper.
            /** @type {number[]} */
            const indices = [];
            /** @type {HTMLElement} */
            let template = lastEl;
            let parent = template.parentElement;
            const SIBLING_LAYOUTS = new Set(['flex', 'inline-flex', 'grid', 'inline-grid']);
            const MAX_DEPTH = 5;
            for (let depth = 0; parent && depth < MAX_DEPTH; depth++) {
              if (SIBLING_LAYOUTS.has(window.getComputedStyle(parent).display)) {
                break;
              }
              indices.push(Array.prototype.indexOf.call(parent.children, template));
              template = parent;
              parent = parent.parentElement;
            }

            // cloneNode copies attributes, so it only carries a source the frontend rendered itself
            const lastSource = readSource(lastEl);
            /** @type {HTMLElement} */
            let insertAfter = template;
            for (let i = mediaEls.length; i < value.length; i++) {
              const wrapperClone = /** @type {HTMLElement} */ (template.cloneNode(true));
              /** @type {HTMLElement} */
              let cloneMedia = wrapperClone;
              for (let j = indices.length - 1; j >= 0; j--) {
                cloneMedia = /** @type {HTMLElement} */ (cloneMedia.children[indices[j]]);
              }
              cloneMedia.setAttribute(CLONE_ATTRIBUTE, '');
              cloneMedia.removeAttribute('id');
              if (lastSource && !cloneMedia.hasAttribute(SOURCE_ATTRIBUTE)) {
                writeSource(cloneMedia, lastSource);
              }
              if (wrapperClone !== cloneMedia) {
                wrapperClone.setAttribute(CLONE_WRAPPER_ATTRIBUTE, '');
              }
              insertAfter.parentNode?.insertBefore(wrapperClone, insertAfter.nextSibling);
              mediaEls.push(cloneMedia);
              insertAfter = wrapperClone;
            }
          }
          mediaEls.forEach((el, index) => {
            const item = value[index];
            if (item && typeof item === 'object') {
              const url = item.url;
              const mime = item.mime;
              setMediaElement(el, url || null, mime);
            } else {
              setMediaElement(el, null);
            }
          });
        } else {
          matchedElements.forEach((element) => {
            if (isMediaTarget(element)) {
              const url = typeof value === 'object' && value !== null ? value.url : value;
              const mime = typeof value === 'object' && value !== null ? value.mime : undefined;
              setMediaElement(element, url || null, mime);
            } else if (
              value == null ||
              typeof value === 'string' ||
              typeof value === 'number' ||
              typeof value === 'boolean'
            ) {
              // Only values that render as text are written. An object value (a relation,
              // component or JSON field) would become "[object Object]", so the element
              // keeps what the frontend rendered.
              element.textContent = value == null ? '' : String(value);
            }
          });
        }

        // Handle nested media asset fields (caption, alt, etc.)
        // These are identified by model=plugin::upload.file in the source attribute
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          const allSourceElements = allSourcedElements();

          allSourceElements.forEach((element) => {
            const sourceAttr = readSource(element);
            if (!sourceAttr) return;

            // Parse the source attribute as URL search params
            const params = new URLSearchParams(sourceAttr);
            const model = params.get('model');
            const elementPath = params.get('path');

            // Only process media asset fields
            if (model !== 'plugin::upload.file' || !elementPath) return;

            // Check if this element's path starts with the field path (e.g., "hero.caption" starts with "hero")
            if (elementPath.startsWith(`${field}.`)) {
              // Extract the property name (e.g., "caption" from "hero.caption")
              const propertyName = elementPath.slice(field.length + 1);
              const propertyValue = value[propertyName];
              if (element instanceof HTMLElement && propertyValue !== undefined) {
                element.textContent = propertyValue == null ? '' : String(propertyValue);
              }
            }
          });
        }

        // Update highlight dimensions since the new text content may affect them
        highlightManager.updateAllHighlights();
        return;
      }

      // The user focused a new input, update the highlights in the preview
      if (event.data.type === INTERNAL_EVENTS.STRAPI_FIELD_FOCUS) {
        const { field } = event.data.payload;
        if (!field) return;

        // Clear existing focused highlights
        highlightManager.focusedHighlights.forEach((highlight) => {
          highlight.classList.remove('strapi-highlight-focused');
        });
        highlightManager.focusedHighlights.length = 0;

        // Set new focused field and highlight matching groups
        highlightManager.setFocusedField(field);
        const matchingGroups = highlightManager.findGroupForPath(field);
        matchingGroups.forEach((group, index) => {
          if (index === 0) {
            const first = group.elements.values().next().value;
            first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          group.highlight.classList.add('strapi-highlight-focused');
          highlightManager.focusedHighlights.push(group.highlight);
        });
        return;
      }

      // The editor popover just closed; rescan groups after the next frame so
      // any in-flight React renders in the iframe have committed first.
      if (event.data.type === INTERNAL_EVENTS.STRAPI_RESCAN_HIGHLIGHTS) {
        requestAnimationFrame(() => {
          highlightManager.rescan();
        });
        return;
      }

      // The user is no longer focusing an input, remove the highlights
      if (event.data.type === INTERNAL_EVENTS.STRAPI_FIELD_BLUR) {
        const { field } = event.data.payload;
        if (field !== highlightManager.getFocusedField()) return;

        highlightManager.focusedHighlights.forEach((highlight) => {
          highlight.classList.remove('strapi-highlight-focused');
        });
        highlightManager.focusedHighlights.length = 0;
        highlightManager.setFocusedField(null);
      }
    };

    window.addEventListener('message', handleMessage);

    // Notify admin of any click on non-highlighted page areas so it can close an open popover.
    // Highlight click handlers call stopPropagation, so this only fires for background clicks.
    const documentClickHandler = () => {
      sendMessage(INTERNAL_EVENTS.STRAPI_IFRAME_CLICK, null);
    };
    document.addEventListener('click', documentClickHandler);

    // Add the message handler to the cleanup list
    const messageEventListener = {
      element: window,
      type: /** @type {keyof HTMLElementEventMap} */ ('message'),
      handler: /** @type {EventListener} */ (handleMessage),
    };

    const documentClickEventListener = {
      element: /** @type {any} */ (document),
      type: /** @type {keyof HTMLElementEventMap} */ ('click'),
      handler: /** @type {EventListener} */ (documentClickHandler),
    };

    return [...highlightManager.eventListeners, messageEventListener, documentClickEventListener];
  };

  /**
   * @param {HTMLStyleElement} styleElement
   * @param {HTMLElement} overlay
   * @param {ReturnType<typeof setupObservers>} observers
   * @param {ReturnType<typeof setupScrollManagement>} scrollManager
   * @param {EventListenersList} eventHandlers
   * @param {HighlightManager} highlightManager
   */
  const createCleanupSystem = (
    styleElement,
    overlay,
    observers,
    scrollManager,
    eventHandlers,
    highlightManager
  ) => {
    win.__strapi_previewCleanup = () => {
      sourceChangeHandler = null;
      observers.resizeObserver.disconnect();
      observers.highlightObserver.disconnect();
      observers.stegaObserver?.disconnect();

      // Clean up scroll listeners
      scrollManager.cleanup();

      // Clear all pending click timeouts
      highlightManager.clearAllPendingClicks();

      // Stop watching blocks-field containers for live resize
      highlightManager.disconnectContainerObserver();

      // Remove highlight event listeners
      eventHandlers.forEach(({ element, type, handler }) => {
        element.removeEventListener(type, handler);
      });

      // Remove this run's own element, not whatever currently holds the id: a newer run may
      // already have created a stylesheet with the same id.
      styleElement.remove();

      overlay.remove();
    };
  };

  /* -----------------------------------------------------------------------------------------------
   * Orchestration
   * ---------------------------------------------------------------------------------------------*/

  setupStegaDOMObserver()
    .catch(() => undefined)
    .then((stegaObserver) => {
      // A newer run started while this one was loading the stega decoder: let it win, and
      // don't leave this run's observer behind.
      if (runId !== win.__strapi_previewRunId) {
        stegaObserver?.disconnect();
        return;
      }

      // Last run wins: tear the previous run down completely before setting up.
      win.__strapi_previewCleanup?.();

      const styleElement = createHighlightStyles();
      const overlay = createOverlaySystem();
      const highlightManager = createHighlightManager(overlay);
      const observers = setupObservers(highlightManager, stegaObserver);
      const scrollManager = setupScrollManagement(highlightManager);
      const eventHandlers = setupEventHandlers(highlightManager);
      createCleanupSystem(
        styleElement,
        overlay,
        observers,
        scrollManager,
        eventHandlers,
        highlightManager
      );
    });
}
