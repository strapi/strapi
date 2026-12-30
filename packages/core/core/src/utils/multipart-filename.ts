const QUOTE = 0x22;
const SEMICOLON = 0x3b;
const BACKSLASH = '\\';
const PARAMETER = 'filename=';

// Characters that end a token value, besides whitespace (RFC 2616 section 19.5.1)
const TOKEN_SEPARATORS = new Set(Array.from('()<>{}[]@,;:"?=/', (char) => char.charCodeAt(0)));

// Same set as `\s` in a JavaScript regular expression
const isWhitespace = (code: number) =>
  code === 0x20 ||
  (code >= 0x09 && code <= 0x0d) ||
  code === 0xa0 ||
  code === 0x1680 ||
  (code >= 0x2000 && code <= 0x200a) ||
  code === 0x2028 ||
  code === 0x2029 ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000 ||
  code === 0xfeff;

// Characters that `.` does not match in a JavaScript regular expression
const isLineTerminator = (code: number) =>
  code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;

const isWordCharacter = (code: number) =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x5f;

const isParameterAt = (value: string, index: number) => {
  if (index + PARAMETER.length > value.length) {
    return false;
  }

  for (let offset = 0; offset < PARAMETER.length; offset += 1) {
    const code = value.charCodeAt(index + offset);
    // ASCII letters only, like a case-insensitive regular expression without the `u` flag
    const lower = code >= 0x41 && code <= 0x5a ? code + 0x20 : code;

    if (lower !== PARAMETER.charCodeAt(offset)) {
      return false;
    }
  }

  return index === 0 || !isWordCharacter(value.charCodeAt(index - 1));
};

const findFileNameValue = (value: string): string | null => {
  const { length } = value;

  const endsValue = (index: number) =>
    index === length ||
    (value.charCodeAt(index) === SEMICOLON &&
      index + 1 < length &&
      isWhitespace(value.charCodeAt(index + 1)));

  // Each search remembers how far it has read and only moves forward, so across every
  // `filename=` in the header each character is read at most once per search
  let closingQuote = -1;
  let closingQuoteScannedTo = 0;
  const findClosingQuote = (from: number) => {
    if (closingQuote >= from) {
      return closingQuote;
    }

    for (let index = Math.max(from, closingQuoteScannedTo); index < length; index += 1) {
      if (value.charCodeAt(index) === QUOTE && endsValue(index + 1)) {
        closingQuote = index;
        closingQuoteScannedTo = index + 1;
        return index;
      }
    }

    closingQuote = -1;
    closingQuoteScannedTo = length;
    return -1;
  };

  let lineTerminator = -1;
  let lineTerminatorScannedTo = 0;
  const findLineTerminator = (from: number) => {
    if (lineTerminator >= from) {
      return lineTerminator;
    }

    for (let index = Math.max(from, lineTerminatorScannedTo); index < length; index += 1) {
      if (isLineTerminator(value.charCodeAt(index))) {
        lineTerminator = index;
        lineTerminatorScannedTo = index + 1;
        return index;
      }
    }

    lineTerminator = -1;
    lineTerminatorScannedTo = length;
    return -1;
  };

  for (let index = 0; index < length; index += 1) {
    if (!isParameterAt(value, index)) {
      continue;
    }

    const start = index + PARAMETER.length;

    if (value.charCodeAt(start) === QUOTE) {
      const end = findClosingQuote(start + 1);
      const lineEnd = findLineTerminator(start + 1);

      if (end !== -1 && (lineEnd === -1 || lineEnd > end)) {
        return value.slice(start + 1, end);
      }

      // a token cannot start with a quote
      continue;
    }

    let end = start;
    while (
      end < length &&
      !TOKEN_SEPARATORS.has(value.charCodeAt(end)) &&
      !isWhitespace(value.charCodeAt(end))
    ) {
      end += 1;
    }

    if (end > start && endsValue(end)) {
      return value.slice(start, end);
    }
  }

  return null;
};

/**
 * Reads the `filename` parameter of a multipart part's Content-Disposition header.
 *
 * It follows the same rules as formidable's own `_getFileName` (the first `filename=` at a word
 * boundary whose value, quoted or a token, is followed by the end of the header or by `;` and
 * whitespace), but reads the header in a single pass, so the time it takes grows linearly with
 * the length of the header.
 */
export const getMultipartFileName = (headerValue: string): string | null => {
  const match = findFileNameValue(headerValue);

  if (match === null) {
    return null;
  }

  return match
    .slice(match.lastIndexOf(BACKSLASH) + 1)
    .replace(/%22/g, '"')
    .replace(/&#(\d{4});/g, (_, code) => String.fromCharCode(Number(code)));
};
