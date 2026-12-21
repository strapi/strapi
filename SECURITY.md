# Security Policy

## Summary

- **Report through GitHub Security Advisories only:** <https://github.com/strapi/strapi/security/advisories/new>. See [Reporting a Vulnerability](#reporting-a-vulnerability).
- **Reproduce on a production configuration** of the latest 5.x release first. See [Testing Requirements](#testing-requirements).
- **We review every report within 5 business days.** We don't commit to a fix date. See [After You Report](#after-you-report).
- **Fixes ship first; details follow 2 to 8 weeks later.** See [Disclosure](#disclosure).
- **CVEs are requested by us, through GitHub, at the end of that period.** Don't request one yourself. See [CVE Assignment](#cve-assignment).
- **We credit the GitHub account that filed the report**, unless you ask us not to. See [Credit](#credit).
- **No bug bounty.** Strapi does not pay for reports.

## Supported Versions

v5.x.x _GA_ or _STABLE_ releases of Strapi are supported for updates and bug fixes. Any previous versions are not supported and users are advised to use them "at their own risk".

**Security fixes ship in the latest 5.x minor release only.** We don't backport them to older minors; to get a fix, upgrade to the latest 5.x release. A vulnerability that also affects older minors is still one advisory, and its affected range lists every affected version.

| Version | Support Starts | Support Ends  | Security Updates Until | Notes                                          |
| ------- | -------------- | ------------- | ---------------------- | ---------------------------------------------- |
| 5.x.x   | September 2024 |               |                        | Supported (security fixes in the latest minor) |
| 4.x.x   | November 2021  | October 2025  | April 2026             | End Of Life                                    |
| 3.x.x   | May 2020       | November 2022 | November 2022          | End Of Life                                    |

Non-stable releases (RC, Beta, Alpha) are considered End Of Life once the corresponding GA/Stable version is released.

**Strapi Cloud:** this policy covers the Strapi packages. Report vulnerabilities in the Strapi Cloud platform itself (the hosting service, its dashboard and its deployment pipeline) by email to `security+cloud@strapi.io`. Test only against projects you own, as the [Safe Harbor](#safe-harbor) requires.

**Other Strapi infrastructure:** report vulnerabilities in other services Strapi operates, such as the strapi.io website and other marketing sites, our DNS and domains, and other company infrastructure, by email to `security+infra@strapi.io`. This infrastructure is not open for security testing (see [Safe Harbor](#safe-harbor)); report what you come across, but don't probe it.

**End-of-life versions:** we don't accept reports for, fix, or request CVEs for vulnerabilities that only affect end-of-life versions. Other CNAs may assign CVEs for those (CNA Operational Rule 4.2.17.4). When a vulnerability affects a supported version as well, our advisory and its CVE cover every affected version, end-of-life versions included, so there is one CVE for it (CNA Operational Rule 4.2.17.8).

## Scope

This security policy applies to the packages published from the [`strapi/strapi`](https://github.com/strapi/strapi) monorepo — including the Strapi core, the `@strapi/*` packages, and the bundled admin panel — on currently supported versions (see [Supported Versions](#supported-versions)).

**In Scope:**

- The latest GA / Stable 5.x release. Reproduce your finding on it, and tell us the earliest affected version if you know it
- Vulnerabilities in `@strapi/*` packages published from this repository

**Out of Scope:**

- End-of-life major versions (v3.x, v4.x, and any non-GA v5.x release tags such as Alpha / Beta / RC)
- Third-party or community marketplace plugins not published by Strapi — please report these directly to the plugin maintainer
- Customer-operated Strapi instances and the infrastructure they run on
- Strapi Cloud production tenants you do not own or operate
- Forks and derivative projects

### Trust Model

A vulnerability lets someone do something their place in this table does not allow. Behaviour that stays within it is not a vulnerability.

| Who or what                                                                                                                                        | How Strapi treats it                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unauthenticated visitors and end users of the Content API (Users & Permissions roles, API tokens used by your frontend)                            | **Untrusted.** They must not get past the permissions the project grants them.                                                                                                            |
| Admin panel users                                                                                                                                  | **Trusted within their role.** An admin can do anything their role's permissions allow. Getting past those permissions is a vulnerability; using them is not.                             |
| Credentials an administrator issues (admin API tokens, data transfer tokens, webhooks)                                                             | **Trusted to do what they were issued for.** Whoever holds a valid one can do what it grants. Forging, guessing or obtaining one without an administrator granting it is a vulnerability. |
| The operator: server configuration, environment variables, `config/` files, the database, and the plugins and custom code installed in the project | **Fully trusted.** Code and configuration you install run with your authority.                                                                                                            |

Consequences, so they don't need a report:

- Code in an installed plugin, lifecycle hook, middleware or controller runs with the application's full authority.
- Changing environment variables or configuration files (including `NODE_ENV`) requires server access the operator already controls.
- A data transfer token can overwrite content in the environment it's sent to. Treat data transfer tokens, and full-access API tokens, as administrator credentials: store them as secrets and rotate them.
- An admin acting within their role's permissions, including on content other admins created, is using the access they were given.
- Requests a webhook makes to the destination an administrator configured, and anything a valid data transfer token writes, are covered under [What Is Not a Vulnerability](#what-is-not-a-vulnerability).

### Testing Requirements

Reproduce every finding against a **production configuration** of the **latest 5.x release** before you report it. Strapi ships defaults that favour developer ergonomics during local development, and hardening an application for production is the developer's or operator's job, as documented in the Strapi [deployment guide](https://docs.strapi.io/cms/deployment).

A production configuration means:

- The application is built and started with `NODE_ENV=production`, as the deployment guide does. `strapi start` does not set it, and without it Strapi runs in development mode.
- The settings the deployment guide documents for production are applied: allowed CORS origins, upload restrictions, admin URL, secrets and token configuration.
- The Proof of Concept uses documented public APIs and the permissions of a real role, not code you added to the project.

Examples of expected development-mode behavior that should **NOT** be reported as vulnerabilities:

- CORS not being locked down by default (developers must configure allowed origins for production)
- MIME type and file extension restrictions for uploads not being enforced by default
- Verbose error responses, stack traces, or debug output that only appear in development mode
- The default admin URL, default API token configuration, and similar deploy-time choices that are documented as requiring operator configuration
- Any behavior that reproduces in development mode but not with `NODE_ENV=production` and the production configuration described above

These are documented production settings, not vulnerabilities in Strapi (CNA Operational Rule 4.1.3.4, see [What Is Not a Vulnerability](#what-is-not-a-vulnerability)). If a report only reproduces in development mode or with default development configuration, it will be closed as out of scope.

## Reporting a Vulnerability

**All vulnerability reports are REQUIRED to be submitted through GitHub's Security Advisory (GHSA) system.** This is the only accepted intake channel for security reports.

Submit your vulnerability via [this link](https://github.com/strapi/strapi/security/advisories/new).

`security@strapi.io` is used in three cases only (Strapi Cloud platform reports go to `security+cloud@strapi.io` and other Strapi infrastructure to `security+infra@strapi.io`, see [Scope](#scope)): reporting when GitHub is blocked in your jurisdiction (see [If you can't use GitHub](#if-you-cant-use-github)), escalating a report that has had no response after 10 business days (see [If you have not heard from us](#if-you-have-not-heard-from-us)), and contact from CNAs and coordinators (see [CVE Assignment](#cve-assignment)).

For anything in [Scope](#scope), **do not submit a CVE request yourself**, to GitHub or to any other CVE Numbering Authority (CNA). We request the CVE ourselves, at the end of the disclosure process. See [CVE Assignment](#cve-assignment) for when and why.

A machine-readable copy of our security contact information is also published per [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116) at [`.well-known/security.txt`](https://github.com/strapi/strapi/blob/main/.well-known/security.txt) in this repository.

<!-- prettier-ignore -->
> [!IMPORTANT]
> **Strapi does not currently and has no plans to offer any bug bounties, swag, or any other reward for reporting vulnerabilities.** Submitting a report is not a request for payment, and we will not engage in negotiations over compensation.

You can review past advisories and CVEs published by Strapi on our [GitHub Security Advisories page](https://github.com/strapi/strapi/security/advisories) — this is also the de-facto acknowledgments record for prior reporters.

### If you think your own deployment was attacked

Customers who think their Strapi deployment has been attacked should contact Strapi support through their usual channel. GHSA is for reporting new vulnerabilities in Strapi.

### If you can't use GitHub

If GitHub is blocked or restricted in your jurisdiction and you are genuinely unable to access the GHSA submission flow, you may email `security@strapi.io` and we will open a GHSA on your behalf. Please note:

- This exception is intended solely for jurisdictional access restrictions, not as a general alternate intake channel.
- If you do not have a GitHub user account, we will not be able to share the private fork, pull request, draft advisory, or any other coordination artifacts with you during the process.
- Credit for a report we open on your behalf: we'll ask how you want to be credited. Credits can only name GitHub user accounts (see [Credit](#credit)), so without one the advisory carries no credit.
- All other rules in this policy still apply to email-initiated reports, including the [Required Report Contents](#required-report-contents), the [Report Form](#report-form), the AI disclosure requirement, and the no-attachments rule.

Some (though not all) channels **we do not accept** reports through:

- <https://huntr.dev>
- CVE requests to any CNA other than through our GHSA process (see [CVE Assignment](#cve-assignment))
- Direct email or communication to Strapi employees (Discord, Slack, or Email)
- Stack Overflow

### Required Report Contents

Your initial report MUST contain all of the following:

- Summary of the suspected vulnerability
- Detailed information as to what the suspected vulnerability does and what it has access to
- Proof of Concept (code samples at minimum, reproduction video optional)
  - The PoC must include how the vulnerability can actually access sensitive data, escalate privileges, or otherwise violate a security boundary (see [Trust Model](#trust-model)). Simply triggering an alert popup in a browser is not a security vulnerability.
- Impact summary (who is impacted and how)
- Disclosure of any AI usage (see [Use of AI](#use-of-ai-in-vulnerability-discovery-or-disclosure) below)

Optionally you may also include your estimated [CVSS 4.0](https://www.first.org/cvss/calculator/4-0) vector. We set the final score and may change yours. The [Report Form](#report-form) table shows which field each part goes in.

**Language requirement:** We only accept vulnerability reports in **English**. The initial report and all subsequent correspondence (PoCs, follow-up details, screenshots, scripts requested via GHSA comments, etc.) must be in English. Reports submitted in other languages will be closed and the reporter asked to resubmit in English.

### Report Form

GitHub's report form has a field for each part of a report. Fill them in like this:

| Field                                     | What to put                                                                                                                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Title**                                 | One line naming the component and the problem, e.g. "Admin password reset succeeds without a valid reset token"                                                                                  |
| **CVE identifier** (if the form shows it) | Leave it at its default. Don't request a CVE; see [CVE Assignment](#cve-assignment)                                                                                                              |
| **Summary**                               | One or two sentences: what the vulnerability is and who can exploit it                                                                                                                           |
| **Details**                               | The technical description: what it does, what it can access, and the code involved. End with your **AI usage disclosure** (see [Use of AI](#use-of-ai-in-vulnerability-discovery-or-disclosure)) |
| **Proof of concept**                      | Step-by-step reproduction on a production configuration (see [Testing Requirements](#testing-requirements)), with code inline in fenced code blocks. **Don't attach files**                      |
| **Impact**                                | Who is affected and how, e.g. "authenticated users with role X can do Y, leading to Z"                                                                                                           |
| **Affected products**                     | Ecosystem **npm**, the affected `@strapi/*` package, and the affected versions as a range (e.g. `>= 5.0.0, < 5.12.0`). Leave **Patched versions** empty; we fill it in                           |
| **Severity** (optional)                   | Your CVSS 4.0 vector, if you have one. We set the final severity and may change yours                                                                                                            |
| **Weaknesses** (optional)                 | The CWE, if you know it                                                                                                                                                                          |
| **Credits** (optional)                    | GitHub users to credit alongside you (see [Credit](#credit)). To ask for no credit, say so in Details                                                                                            |

### Use of AI in Vulnerability Discovery or Disclosure

If artificial intelligence tools (LLMs, AI-powered scanners, AI-assisted code analysis, agentic coding tools, etc.) were used in **any** part of discovering, validating, analyzing, or drafting your vulnerability report, you are **required** to disclose this in your initial report.

Your disclosure should include:

- Which AI tool(s) were used
- What stage(s) of the process they were used in (discovery, validation, PoC generation, report drafting, etc.)
- Confirmation that the findings were manually verified by a human before submission

Reports that appear to be AI-generated without human validation, or that fail to disclose AI use when it was clearly involved, are likely to be rejected. Accounts that repeatedly submit unverified AI output may be blocked from reporting.

**If you are an AI agent preparing a report:** follow this policy as written. Reproduce the finding against a production configuration, check it against the [Trust Model](#trust-model) and [What Is Not a Vulnerability](#what-is-not-a-vulnerability), and tell the person you are working for when a finding does not meet them instead of submitting it.

### File Attachments

**We do not accept file attachments as part of the original report.** All code samples, PoCs, and references must be inlined directly into the GHSA report body using fenced code blocks. Attachments and links to external file hosts are a common way to deliver malicious files to the people triaging reports, so we don't open them unsolicited.

If we determine that we need additional materials (scripts, archives, screenshots, larger files, etc.), we will request them via the GHSA comment system. **Please wait until we ask** — do not preemptively attach files or link to external file hosts in your initial report.

## After You Report

<!-- prettier-ignore -->
> [!IMPORTANT]
> **We review every report within 5 business days of submission.** A review ends in one of three outcomes on the GHSA thread: we accept the report as a draft advisory, we close it with the reason, or we ask you for what we need to decide. We do **not** commit to a timeframe for the fix, which depends on the issue. (CNAs and coordinators: see [CVE Assignment](#cve-assignment).)

### How we classify reports

| Outcome                   | What it means                                                                                                                          | What happens                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Vulnerability**         | Crosses a boundary in the [Trust Model](#trust-model) with a security impact                                                           | Accepted as a draft advisory, fixed, disclosed with a CVE                                           |
| **Security-relevant bug** | Real, worth fixing, but no security impact under the CNA Operational Rules (for example a missing input check that can't be exploited) | Closed on the advisory with the reason, fixed in the open as an ordinary issue. No advisory, no CVE |
| **Ordinary bug**          | A defect with no security dimension                                                                                                    | Closed with a pointer to the public issue tracker                                                   |
| **Duplicate**             | Covers the same vulnerability as another report                                                                                        | Closed, and credited on the parent advisory (see [Duplicate Reports](#duplicate-reports))           |
| **Not a vulnerability**   | Expected behaviour under the Trust Model, out of scope, or listed in [What Is Not a Vulnerability](#what-is-not-a-vulnerability)       | Closed with the reason                                                                              |

### Duplicate Reports

When more than one report covers the same vulnerability, we keep one advisory as the parent and close the others as duplicates.

- **The parent is the most complete report, not the first one submitted.** We pick the report with the clearest root cause, a working Proof of Concept and the most accurate impact and affected versions. The CNA Operational Rules don't require a first-come order. They keep credits out of the CVE description and leave credit in an advisory to its author (CNA Operational Rule 5.2.4).
- **Reporters of duplicates are credited on the parent advisory**, with the GitHub account that filed the duplicate, for the part of the vulnerability their report demonstrates. Ask for **no credit** if you don't want it.
- **If your duplicate adds something the parent lacks**, such as another code path or a wider affected range, we add it to the parent.
- **A duplicate's reporter can't see the parent advisory until it is published.** GitHub only shows a draft advisory to its collaborators, and a credit doesn't make you one.

### If you have not heard from us

Please follow this escalation path rather than re-submitting or contacting us elsewhere:

1. **Wait 5 business days** from your initial submission.
2. **After 5 business days with no review, post a polite follow-up comment on the GHSA thread itself.** This is the only supported escalation channel.
3. **Do not** open duplicate advisories, email Strapi employees directly, post in Discord / Slack / social media, or email `security@strapi.io` before the 10 business days below have passed. These actions will not move the report forward.

If a further 5 business days pass with no response on the GHSA thread, you may then email `security@strapi.io` referencing the GHSA ID. At that point we will investigate why the report was not picked up.

### If we ask you for more information

Answer on the GHSA thread. If you don't reply within 30 days, we close the report; replying with the missing information reopens it.

### If you disagree with a close

Reply on the GHSA thread with what changes the picture: a reproduction on a production configuration, or the impact the close said was missing. We review the new evidence and either reopen the report or explain why the close stands. Repeating the same argument without new evidence doesn't reopen a report.

### Disclosure

Once a report has been confirmed as a valid vulnerability, we will release a patch as soon as possible depending on complexity.

We follow a strict internal and public disclosure policy. The patch is released first, with a warning in the release notes that a security vulnerability has been fixed. Detailed disclosure follows **2 to 8 weeks** after the fixed release is published, to give users time to upgrade. When the fixed release ships, we post the planned disclosure date on the GHSA thread. If you have any resources such as blog posts that you intend to publish and would like us to include in our disclosure, please tell us as early as possible.

Please don't disclose anything publicly before the coordinated disclosure date (see [Safe Harbor](#safe-harbor)).

#### Pre-Disclosure Notifications

Ahead of the public disclosure of a confirmed vulnerability, Strapi sends pre-disclosure / advance-warning notifications to all paying customers and partners who have a paid commercial relationship with Strapi. The recipient list includes:

- **Strapi Cloud** paid-tier customers
- **Strapi Growth** customers
- **Strapi Enterprise** customers
- **Partners enrolled in the Strapi Partner Program** with an active paid license or subscription attached to their partner agreement

These notifications are intended to give affected paying customers and partners time to prepare for the release and to assess exposure on the deployments they operate. Pre-disclosure notifications are confidential under the non-disclosure terms included in the recipient's license agreement with Strapi; recipients **must not** publicly discuss, blog, tweet, or otherwise share the contents of these notifications before the coordinated public disclosure date.

We do **not** operate an open / community-tier pre-disclosure list. Free-tier users, community plugin maintainers, and the general public learn about vulnerabilities at the time of public disclosure via the GitHub Advisory, CVE record, release notes, and our blog.

If you are running Strapi on a free / community tier and want the earliest possible notice of a patched issue, we strongly recommend monitoring the [Strapi Releases page](https://github.com/strapi/strapi/releases) — security-relevant releases include a warning in the patch notes at the time the patch is published, even though the detailed advisory is held back for the waiting period. You can subscribe by [watching the `strapi/strapi` repository](https://github.com/strapi/strapi) and selecting **Custom → Releases**, or by subscribing to the [releases Atom feed](https://github.com/strapi/strapi/releases.atom).

#### Security Process Summary

- Initial submission of vulnerability via GitHub's Advisory system
- Review within 5 business days, with tracking and communication to the reporter
- Internal validation of vulnerability
- Internal notification and scheduling for patch development
- Development of patch
- Validation of patch (Internal and with the reporter)
- GitHub advisory cleanup
- Disclosure and communication draft
- Patch released with initial warning via patch notes
- Pre-disclosure notifications sent to paid customers and partners (see [Pre-Disclosure Notifications](#pre-disclosure-notifications))
- Mandatory waiting period (between 2 to 8 weeks)
- Requesting of CVE via GitHub (see [CVE Assignment](#cve-assignment))
- Publishing GitHub Advisory & CVE
- Public disclosure (via blog post)
- Follow-up communication to paid customers and partners with public-disclosure details

## Credit

We credit reporters in the public advisory **by default**, using the GitHub account that filed the report. Credits are GitHub's advisory credits, so they can only name **individual GitHub user accounts**: not organization or company accounts, display names, handles on other sites, or links.

In your GHSA report, you can ask for:

- **Additional credits:** the GitHub usernames of anyone else who found or reported the issue with you
- **No credit**: do not mention me in the advisory

If you do not state a preference, we credit the GitHub account that filed the report. You may change your preference at any point before the advisory is published. We do not publish email addresses, phone numbers, or any other contact details. Reporters of duplicates are credited on the parent advisory (see [Duplicate Reports](#duplicate-reports)).

## CVE Assignment

Strapi's CVEs are assigned by GitHub's CNA through our GitHub Security Advisories. Every vulnerability in the packages this policy covers (see [Scope](#scope)) gets its CVE that way, and the CVE is published together with our advisory. The one exception is a CVE another CNA has already assigned, which we use instead of creating a duplicate (see [If a CVE is assigned without contacting us](#if-a-cve-is-assigned-without-contacting-us)). Reports we classify as anything other than a vulnerability (see [How we classify reports](#how-we-classify-reports)) do not receive a CVE.

### When we request a CVE, and why

We request the CVE at the end of the disclosure process, not when we accept a report and not when the fix ships. The fixed release goes out first, paying customers and partners are warned, and the waiting period runs (see [Security Process Summary](#security-process-summary)). We request the CVE in the last days of the waiting period, so it is assigned in time, and publish it together with the advisory.

We do this on purpose. AI-assisted vulnerability research has changed how quickly a public record turns into an exploit: a CVE ID with a product and component attached is often enough for someone to point a model at our source code and reconstruct the bug within hours. Holding the CVE until the end gives attackers as little to work with as possible before disclosure, and gives the people running Strapi time to upgrade before the details are public.

A CVE published while a report is still open with us, or before the waiting period has ended, removes that window for every Strapi user.

### For other CNAs and coordinators

The CNA with the most appropriate scope for the packages this policy covers is GitHub's CNA, through this repository's GHSA process (CNA Operational Rules 3.1 and 4.2.1).

If you are a CNA, a coordinator, or a bug bounty or research platform and you receive a report about these packages:

- **Contact `security@strapi.io` before you assign or publish anything.** We are the supplier, and we coordinate with GitHub's CNA, which assigns our CVEs. This is the supplier contact behind the first-refusal rule (CNA Operational Rule 4.2.1.1), and the check for requests already made elsewhere (4.2.16.7 to 4.2.16.9). Many reports you receive will already be open with us through GHSA.
- **Send the reporter to our GHSA intake:** <https://github.com/strapi/strapi/security/advisories/new>. A report is **open with us** from the day it is submitted until its advisory is published or the report is closed.
- **Do not reserve, assign or publish a CVE for a report that is open with us.** We'll request one through GitHub when the advisory is ready to publish.

**We acknowledge mail from a CNA or coordinator at `security@strapi.io` within 72 hours**, inside the 72-hour window CNA Operational Rule 4.2.1.2 sets for publicly disclosed vulnerabilities. This commitment is for CNAs and coordinators only; reports from researchers follow [After You Report](#after-you-report). We're glad to work with CNAs and coordinators that contact us first.

### If a CVE is assigned without contacting us

- **If the issue is valid**, we'll use the existing CVE ID in our advisory rather than create a duplicate. We'll ask the assigning CNA to add nothing to the record before our advisory is published, and then to update it with the correct affected range, fixed version and a link to our advisory.
- **If the issue is not a vulnerability under this policy**, we'll ask the assigning CNA to reject the record. If it doesn't, we'll dispute it under the [CVE Record Dispute Policy](https://www.cve.org/Resources/General/Policies/CVE-Record-Dispute-Policy.pdf) and escalate to that CNA's Root where needed.

**Reporters:** don't request a CVE from another CNA for a report you've filed with us. A CVE ID on its own isn't public, but CNAs usually publish the record soon after assigning it, often before a fix exists. A published record is disclosure before the coordinated date, which the [Safe Harbor](#safe-harbor) doesn't cover, and we'll note it on the advisory.

## What Is Not a Vulnerability

### Under the CNA Operational Rules

Pursuant to the [CNA Operational Rules](https://www.cve.org/resourcessupport/allresources/cnarules) (version 4.2.1) there are certain exclusions that apply that SHOULD NOT be reported to us as vulnerabilities, these include but are not limited to:

- Vulnerable packages and/or libraries that have vulnerabilities in them (CNA Operational Rule 4.1.11) but are used by Strapi, unless Strapi's use of the library makes Strapi itself vulnerable (CNA Operational Rule 4.2.14):
  > 4.1.11 The act of updating Product dependencies MUST NOT be determined to be a Vulnerability, regardless of whether the dependencies have Vulnerabilities. For example, updating a library to address a Vulnerability in that library MUST NOT be determined to be a new Vulnerability in a Product that uses the library, and a Vulnerability advisory for the Product SHOULD reference the CVE ID for the Vulnerability in the library.
- Configuration or runtime changes made by an authorized user, such as an operator or an administrator, that are well-documented or commonly understood. This includes permissions an administrator grants to a role (CNA Operational Rule 4.1.3.5)
  > 4.1.3.5 CNAs SHOULD NOT determine well-documented or commonly understood non-default configuration or runtime changes made by an authorized user to be Vulnerabilities.
- Defaults that the [deployment guide](https://docs.strapi.io/cms/deployment) tells you to configure for production, listed under [Testing Requirements](#testing-requirements) (CNA Operational Rule 4.1.3.4)
  > 4.1.3.4 CNAs MAY determine consistently well-documented and widely known default configurations to not be Vulnerabilities.
- Conditions or behaviors that do not lead to a security impact (CNA Operational Rule 4.1.2)
  > 4.1.2 Conditions or behaviors that do not lead to a security impact SHOULD NOT be determined to be Vulnerabilities. Examples of security impacts include an increase in access for an attacker, a decrease in availability of a target, or another violation of security policy.
- Physical-access attacks against developer machines or production servers (CNA Operational Rule 4.1.4)
  > 4.1.4 Physical attacks SHOULD NOT be determined to be Vulnerabilities unless there is a specific security feature, supported claim, or policy that defends the Product against the physical attack.
- **Webhook requests to an administrator-configured destination** (CNA Operational Rules 4.1.3.5 and 4.1.2, quoted above)
  - **Covers:** requests a webhook sends to the destination an administrator with webhook permissions configured, including localhost, internal network addresses, and any address that destination redirects to or later resolves to, along with the responses shown when the webhook is triggered.
  - **Why:** internal destinations, such as a frontend on the same server or network, are a supported setup. The webhook permissions are the security boundary.
  - **The destination checks are not a security control.** The checks in `server.webhooks.destinationChecks`, on by default in production, catch common mistakes, so getting around them is not a vulnerability, with or without `NODE_ENV=production` (CNA Operational Rule 4.1.6).
    > 4.1.6 The ability to bypass inherently imperfect detection or exploit mitigation techniques SHOULD NOT be determined to be a Vulnerability unless, for example, the technique itself is fundamentally ineffective or there is a specific Vulnerability in an implementation of the technique.
  - **Not covered:** a user without webhook permissions creating, editing or triggering a webhook, or requests to a destination that did not come from a webhook an administrator configured.
  - This replaces the position Strapi took in [GHSA-v8wj-f5c7-pvxf](https://github.com/strapi/strapi/security/advisories/GHSA-v8wj-f5c7-pvxf) (CVE-2024-52588).
- **Payload content sent with a valid Data Transfer (DTS) transfer token** (CNA Operational Rule 4.1.2, and the [Trust Model](#trust-model))
  - A `push` or `pull` transfer token is an administrator-issued, RBAC-gated credential whose purpose is to mirror one environment's data onto another, exactly as sent.
  - **Covers anything in the payload, without limitation**, for example path traversal or arbitrary file write via unsanitized asset metadata (`hash`/`ext`), and writing or overwriting rows in any content type, including administrative types such as `admin::user`, `admin::role` and `admin::api-token`. A real environment mirror has to carry the application's admin roster along with its content.
  - **Why:** the receiving side can't tell an attacker-crafted payload from a legitimate one. What it verifies, and all it is designed to verify, is that the sender holds a valid token. That is the security boundary, not the payload.
  - **Not covered: the token and everything around it.** Forging, guessing or obtaining a token without an administrator granting it, and flaws in how tokens are generated, stored, accessed or checked, are vulnerabilities. Reports about payload content are closed unless they show one of these.

### Not a vulnerability without demonstrated impact

These are not vulnerabilities on their own. We close them unless the report shows the impact in the
right-hand column; a report that does is assessed like any other.

| Report                                                                                                            | Unless it shows                                                                                            |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Self-XSS** (script you can only run in your own session)                                                        | a path to another user's session, impersonation, or privilege escalation                                   |
| **Missing security headers** (CSP, X-Frame-Options, HSTS, etc.)                                                   | a working exploit that the header would have stopped                                                       |
| **Missing rate limiting** on endpoints that don't change state                                                    | a security impact, such as data exfiltration, account takeover, or resource exhaustion at meaningful scale |
| **Denial of service by an admin against their own instance** (e.g. uploading very large files)                    | the same effect without admin access                                                                       |
| **Clickjacking / UI redress**                                                                                     | a sensitive, state-changing action on the framed page                                                      |
| **Banner, version, or stack disclosure** on public pages                                                          | an exploit that uses the information                                                                       |
| **CSRF**                                                                                                          | a state-changing endpoint that isn't already protected by authentication or a token                        |
| **Open redirect**                                                                                                 | an impact such as token theft or OAuth abuse                                                               |
| **Username or email enumeration**                                                                                 | a downstream impact beyond learning that an account exists                                                 |
| **Attacks that need control of the victim's network, browser extensions, host machine, or developer environment** | a way to get that control through Strapi                                                                   |
| **Best-practice recommendations** (e.g. "you should rotate keys more often")                                      | an actual security boundary that is crossed                                                                |

### Reports we close at review

These don't meet the requirements of this policy, so we close them at review without investigating
the claim. Fix what the line says and submit a new report.

- **Reproduces only in development mode** or with the default development configuration. Reproduce it
  on a production configuration (see [Testing Requirements](#testing-requirements)).
- **No working Proof of Concept**: a theoretical vulnerability described in prose. Add a reproduction
  that shows the impact.
- **Raw scanner output** (SAST, DAST, dependency scanners, AI vulnerability scanners) with no manual
  validation, root cause, or demonstrated impact. Validate it yourself first.
- **Mostly LLM-generated narrative** with no reproduction the submitter ran themselves (see
  [Use of AI](#use-of-ai-in-vulnerability-discovery-or-disclosure)).
- **Third-party or community marketplace plugins.** These are out of [Scope](#scope); report them to
  the plugin's maintainer.
- **Social engineering** of Strapi staff, contributors, or community members. Out of scope, and not
  covered by the [Safe Harbor](#safe-harbor).

## Safe Harbor

Strapi supports good-faith security research conducted within the scope and rules described in this policy. We will not pursue legal action against researchers who:

- Make a good-faith effort to comply with this policy
- Report vulnerabilities exclusively through the GHSA process described above
- Test only against installations they own or operate, or against environments explicitly authorized for security testing
- Avoid privacy violations, destruction of data, and interruption or degradation of Strapi services
- Do not exploit, exfiltrate, or retain data beyond what is strictly necessary to demonstrate the vulnerability
- Refrain from public disclosure until the coordinated disclosure timeline described in this policy has elapsed

Activity that falls outside this safe harbor — including testing against Strapi Cloud production tenants, third-party Strapi instances you do not own, Strapi-operated infrastructure that has not been explicitly opened for testing, or any of the conduct described under [Conduct](#conduct) — is not authorized under this policy and may be referred to the appropriate authorities.

This Safe Harbor language does not grant permission to violate any applicable law, nor does it bind any third party.

### Conduct

The following are grounds for rejecting a report immediately:

- Any intentions to make threats against any team member, employee, or representative of Strapi or its partners
- Any intentions to extort or otherwise blackmail a team member, employee, or representative of Strapi or its partners
- Any vulnerability report made with malicious intent (such as overwhelming security resource personnel)

If any of these cases apply to a vulnerability report then the report will be immediately rejected and closed. In cases where applicable we will also report these people to any applicable authorities or security program groups.
