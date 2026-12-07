# Snyk free tier for a public GitHub repo — research report (2026-12-06)

**Task ID:** SNYK-FREE-TIER (read-only research). **Decision supported:** whether to add Snyk scanning to the public GitHub repo `murban27/Skip-leg`, and what account, secret, and workflow permissions that would require. This report presents facts and options; it does **not** implement or change any workflow.

**Method/limits.** Shell is denied for this subagent (`{"type":"permission.rejected","message":"Permission denied: shell"}`), so no local command was run. Repository facts come from `glob`/`read`. External facts were fetched 2026-12-06 with `websearch`/`webfetch` against primary sources: `snyk.io/plans`, `snyk.io/open-source`, `docs.snyk.io` (`.md` endpoints and `?ask=` query API), `github.com/snyk/actions` raw files and `api.github.com` tags/releases, `docs.github.com`, `github.com/google/osv-scanner`. The `snyk.io/plans` page rendered its **Enterprise** tab to `webfetch`; the **Small teams** tab content is quoted from the search index of that same URL. Third-party pricing aggregators are used only to flag a discrepancy, never as authority. Inferences are labelled explicitly. No files other than this report were written.

---

## Question

Is Snyk free for this public repo; what do the Free plan limits actually count; which official Maven GitHub Action, token, and permissions would be needed; what data is uploaded; and which no-secret alternatives already exist for a public GitHub repository?

## Findings

### F1. Plans, limits, and public-repo treatment (December 2026)

1. **Free plan exists and covers all four products.** The pricing page's Small teams tab says Free = $0/month, "Access to SCA, SAST, IaC & Container", real-time code scanning, IDE/CLI/SCM integrations; Team = $25/month for teams "up to 10 developers", "Free plan, plus: Increased test limits per product, Jira integration, Next business day support" (<https://snyk.io/plans/>). Both plans are flat-rate; Enterprise is a credit-based Platform Subscription (1 credit = $1) — the same page, Enterprise tab.

2. **Monthly test limits (Free):** **Open Source 200, Code 100, IaC 300, Container 100**. Source 1: pricing FAQ: "If you sign up with our 'Free' plan, the limits are: Open Source, 200 tests; Code, 100 tests; IaC, 300 tests; Container, 100 tests" (<https://snyk.io/plans/>). Source 2: Snyk docs: "For the Free plan, the monthly limits are 200 tests for Open Source, 100 tests for Code, 300 tests for IaC, and 100 tests for Container" (<https://docs.snyk.io/platform-administration/snyk-platform-subscription/legacy-plans/usage-settings>). A third-party aggregator claimed the docs list Open Source at 400 (<https://www.usagepricing.com/blueprint/snyk>); the primary doc fetched today says **200**, so 400 is stale or wrong.

3. **Project limit: conflicting published numbers — unresolved.** Snyk docs state Free = **10,000 Projects per Organization**, Team = 25,000, and "On the Free and Team plans, you can create up to five Organizations in your Tenant" (<https://docs.snyk.io/scan-fix-and-prevent/scan-with-snyk/snyk-projects/maximum-number-of-projects-in-an-organization>). Separately, several independent 2026 snapshots of the pricing comparison table report "5 projects" (Free) and "100 projects" (Team) (e.g. <https://saascritique.com/reviews/snyk/>, <https://seekanddeploy.io/tools/snyk>). Because `webfetch` could not render that table, the discrepancy is **not resolved**; the only primary-source number verified here is 10,000 Projects/Organization.

4. **Users/contributors.** No numeric user cap appears in the primary Free-plan text retrieved; the plan is described as "For individual developers and small teams". Snyk counts "contributing developers" as developers with a commit in the last 90 days **to a private repo monitored by Snyk** and explicitly "does not count contributions to public (open-source) repos" (<https://snyk.io/plans/> FAQ; <https://docs.snyk.io/platform-administration/snyk-platform-subscription/legacy-plans/usage-settings>). **Inference:** this public repo's contributor count would not consume a contributor allowance.

5. **Public repos do not consume the test quota.** "The applicable test limits apply to private repositories only" (<https://docs.snyk.io/snyk-data-and-governance/what-counts-as-a-test>); contributor counting likewise excludes public repos (item 4). There is **no automatic "unlimited for any public repo" entitlement** in the pricing page: a separate **Secure Developer Program** offers "full enterprise entitlements ... with no usage limits", but only for qualifying open-source maintainers (community project not corporate-backed; link back to Snyk; co-branding permission) and **requires an application** (<https://snyk.io/open-source/>).

### F2. What counts as a "test", and GitHub Actions runs

1. **Two categories.** *Recurring*: triggered by Snyk per configured cadence (daily/weekly), implemented via cron typically in the SCM. *Manual*: API calls, CLI commands, IDE save/autosave, pull-request checks, SCM push tests, Web UI import/retest (<https://docs.snyk.io/snyk-data-and-governance/what-counts-as-a-test>).

2. **Counting rule is per product, not per finding:** Snyk Open Source = number of **manifest files** in which vulnerabilities are identified (one repo may contain many); Snyk Code = number of **repositories** scanned; Container = number of **dockerfiles/container files and images**; IaC = number of **terraform/IaC files** (same doc). Counters and limits are separate per product.

3. **Plan-specific nuances:** on Free, limits apply to **all** products, including Container and IaC; on Team/Enterprise only Code and Open Source are limited, and IDE-triggered tests do not count (so IDE tests **do** count on Free) (same doc).

4. **GitHub Actions:** a Snyk CLI invocation inside Actions is a CLI/manual test by the doc's taxonomy; PR checks/push tests are also manual triggers. However, because limits apply to private repositories only (F1 item 5), **runs against this public repo consume no Free monthly quota**. **Inference, not stated explicitly in the docs:** `snyk monitor` is documented as "send data to Snyk and be alerted when new vulnerabilities are discovered" (snyk/actions README) and is absent from the explicit trigger list; its quota classification was not verified. The public-repo exemption still applies.

### F3. Official Snyk GitHub Actions for Maven

1. **Actions available.** `snyk/actions/maven` (Docker image `docker://snyk/snyk:maven`), `snyk/actions/maven-3-jdk-17` (`docker://snyk/snyk:maven-3-jdk-17`), plus JDK 11/21/24 variants and `snyk/actions/setup` (installs only the Snyk CLI for an existing toolchain). Action inputs: `command` (default `test`, can be `monitor`), `args`, `json` (default `false`) — raw `maven/action.yml` and `maven-3-jdk-17/action.yml` on `master` and tag `v1`; supported-actions list in <https://github.com/snyk/actions/blob/master/README.md>; Snyk Maven docs at <https://docs.snyk.io/developer-tools/integrations/snyk-ci-cd-integrations/github-actions-for-snyk-setup-and-checking-for-vulnerabilities/snyk-maven-action>.

2. **Current tag/version.** `api.github.com/repos/snyk/actions/releases/latest` → `v1.0.0`, published **2025-10-03**, body: "The GitHub Action should be considered ready for use in production pipelines"; tags `v1` and `v1.0.0` point to the same commit `9adf32b…`. Both `maven/action.yml` and `maven-3-jdk-17/action.yml` exist at tag `v1` (fetched successfully). **The README and current Snyk docs examples still use `@master`**, a moving branch; pinning `@v1` is the verifiable stable choice.

3. **Secret.** `env: SNYK_TOKEN: ${{ secrets.SNYK_TOKEN }}` is required; token comes from Snyk account settings or `snyk config get api`; "Every Snyk account has this token" (snyk/actions README; <https://docs.snyk.io/developer-tools/snyk-cli/authenticate-to-use-the-cli>). Workflows must create a repo secret named `SNYK_TOKEN` (Settings → Secrets and variables → Actions). **Fork PRs do not receive repo secrets**, so Snyk steps fail on fork pull requests (README and Snyk GitHub Actions doc).

4. **`with: args:` examples** documented for Maven: `--severity-threshold=high`; `--sarif-file-output=snyk.sarif`; `--file=<path>/pom.xml`; `--all-projects`; `command: monitor` for continuous monitoring (<https://docs.snyk.io/.../snyk-maven-action>; `snyk test` CLI doc at <https://docs.snyk.io/developer-tools/snyk-cli/commands/test>; severity values low/medium/high/critical).

5. **SARIF → Code Scanning.** Documented pattern: Snyk step with `continue-on-error: true` (Snyk fails the job on findings, which would skip the upload), then `github/codeql-action/upload-sarif` with `sarif_file: snyk.sarif`. Required permission: `permissions: security-events: write`; for **private** repos also `actions: read` and `contents: read`. No GitHub Advanced Security licence is needed for a **public** repo (<https://docs.snyk.io/.../snyk-maven-action>; <https://docs.github.com/en/billing/concepts/product-billing/github-advanced-security> "free use of GitHub Advanced Security features"). Snyk docs show `@v3`; the action currently has tags through `v4.39.5`, and `upload-sarif/action.yml` exists at that tag (it runs on `node24` and requires `security-events: write`). **Inference:** `@v4` is usable with the same `sarif_file` input, but the official Snyk example has not been updated.

6. **`ubuntu-latest` + Java 17/Maven 3.9.** Both `snyk/actions/maven` variants are **Docker container actions** with their own bundled toolchain, so the host's Java/Maven version is not used by those steps (raw `action.yml`: `runs.using: docker`). `maven-3-jdk-17` is the Java-17-matching variant. Alternatively `snyk/actions/setup` + `actions/setup-java` with Java 17 uses the host Maven. Repo-local prior research records `ubuntu-latest` = Ubuntu 26.04 with **Maven 3.9.15** and Java 17 preinstalled (Java 25 is default) at `docs/research/2026-12-06-github-actions-backend-ci.md:55-58`, and `backend/pom.xml:21-23` requires Java 17.

7. **Repo-specific multi-module detail.** `glob **/pom.xml` finds exactly one file, `backend/pom.xml`; it has no `<modules>` block (read lines 1-86), so no reactor handling is needed today. CLI supports `--all-projects` (auto-detect all manifests) and `--maven-aggregate-project` for aggregate reactors (compiles so modules resolve, reports each `pom.xml`), but the two **cannot be combined**; in a monorepo, `--file=backend/pom.xml` targets one manifest (Snyk CLI `test` doc and Java/Kotlin CLI doc).

### F4. Public repo: paid plan, GitHub App, or only a token?

1. **Only a token is needed for CLI-based CI scanning.** The docs' "Authenticate in a CI/CD or GitHub action" and "Install the Snyk CLI → GitHub actions" sections require only a Snyk account and `SNYK_TOKEN` (F3 item 3); no GitHub App installation is mentioned for that path. **Inference:** the Snyk GitHub **Cloud App is a separate Organization-level SCM integration** (repo import into the Snyk UI, PR checks, webhooks), requiring Snyk Org Admin + GitHub Org/Repo Admin and permissions Metadata(read), Checks(rw), Contents(rw), Commit status(rw), Pull request(rw), Repository hooks(rw) (<https://docs.snyk.io/developer-tools/integrations/scm-integrations/user-permissions-and-access-scopes>, <https://docs.snyk.io/developer-tools/integrations/scm-integrations/organization-level-integrations/github-cloud-app>). It is not a prerequisite for `snyk test` in Actions.

2. **Data uploaded — Snyk Open Source:** manifest/lock/config files, dependency names and versions, license names/copyright, repository-specific info, Git push/PR info (contributor name, filenames, timestamps); with SCM Workspaces enabled, a short-lived shallow clone; with CLI `--unmanaged`, source files are hashed and only signatures/filenames stored; opt-in features (Go/.NET full-source, reachable vulnerabilities) upload repository contents temporarily and delete them after analysis (<https://docs.snyk.io/snyk-data-and-governance/how-snyk-handles-your-data>). **Inference:** a Maven `snyk test` action therefore sends `backend/pom.xml` and resolved dependency metadata, not the full source tree.

3. **Data uploaded — Snyk Code (if added later):** source files are bundled and sent for one-time analysis (`.gitignore`/`.dcignore`/`.snyk` filtering; from 2026-09-14 `.gitignore` excludes only untracked files; CLI ≥ 1.1307); source is cached for the provider minimum — AWS EU/AU/Private 24–48 h, GCP US 24 h — then only issue location/ID/explanations remain; "Snyk Code does not use any customer code ... for engine training purposes"; all data handled to SOC 2; data residency is **Enterprise-only** (<https://docs.snyk.io/snyk-data-and-governance/how-snyk-handles-your-data>, <https://docs.snyk.io/snyk-data-and-governance/regional-hosting-and-data-residency>, <https://docs.snyk.io/scan-fix-and-prevent/scan-with-snyk/snyk-code>).

### F5. Free, no-secret alternatives already available on a public repo

All four are free on public GitHub repositories and require **no Snyk account and no third-party secret**.

1. **Dependabot alerts + security updates:** included on all GitHub plans; the dependency graph is enabled for public repos; alerts fire on new advisories or graph changes on the default branch; security updates open fix PRs (<https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-alerts>, <https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-security-updates>, <https://docs.github.com/en/code-security/getting-started/github-security-features>). Need only repo settings, not workflow YAML.

2. **Dependency review action:** `actions/dependency-review-action@v4` with `permissions: contents: read`, on `pull_request`. "The action is available for all public repositories, as well as private repositories that have GitHub Code Security or GitHub Advanced Security enabled" (<https://docs.github.com/en/code-security/concepts/supply-chain-security/dependency-review>, <https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/manage-your-dependency-security/configure-dependency-review-action>).

3. **CodeQL code scanning:** default setup prerequisites are Actions enabled + publicly visible repo (or Code Security for private); "code scanning ... available for public repositories by default"; CodeQL CLI is free for public repositories; workflow runs consume GitHub Actions minutes (<https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/configure-code-scanning/configure-code-scanning>, <https://docs.github.com/en/code-security/concepts/code-scanning/codeql/codeql-cli>, <https://docs.github.com/en/billing/concepts/product-billing/github-advanced-security>).

4. **OSV-Scanner:** open-source CLI (Google) supporting Maven `pom.xml`, containers, lockfiles, license checks, offline mode, and guided remediation for Maven `override` strategy. It queries OSV.dev (package names, versions, ecosystems, file hashes) and deps.dev (names/versions/ecosystems; **no source code transmitted**); no account or secret is required (<https://github.com/google/osv-scanner/blob/main/README.md>). It can be invoked from a workflow with the built-in `GITHUB_TOKEN` if SARIF upload is desired.

### F6. Current caveats

1. **Deprecation:** `snyk/actions` marks dotNET, Gradle-jdk11/12/14/16/17/21, Java `Maven-3-jdk-20`, `Maven-3-jdk-22`, Python-3.6/3.7/3.8 and Scala deprecated; `Maven`, `Maven-3-jdk-11/17/21/24` remain supported. GitHub Issues are disabled on that repo since August 2025; support goes through <https://support.snyk.io/> (snyk/actions README, `variants` file).

2. **Node runtime:** Snyk language actions are Docker actions (`runs.using: docker`), so runner Node version does not affect them; the SARIF uploader is a Node action (`node24` at `codeql-action` v4.39.5), and Snyk's docs still show upload-sarif `@v3` while `v4` tags exist (F3 items 1, 5).

3. **Rate limits:** no Snyk CLI/API rate-limit numbers are published in the primary pages retrieved; GitHub Actions minutes are free for public repos but subject to GitHub usage limits (<https://docs.github.com/en/code-security/concepts/code-scanning/code-scanning>). **Unverified:** any Snyk-side request throttling. The published, actionable quota is the per-product test limit, which applies to private repos only.

4. **False positives / triage:** Snyk documents ignore and suppression workflows (Open Source via `.snyk`/UI; Snyk Code via UI or `snyk ignore create`, **not** `.snyk` finding ignores) and custom sanitizers to reduce Code taint-flow false positives; ignored Code findings are hidden from CLI output by default (<https://docs.snyk.io/scan-fix-and-prevent/fix/prioritize-issues-for-fixing/ignore-issues>, <.../custom-sanitizers>). Some triage is therefore expected.

5. **Multi-module/monorepo:** single POM today (F3 item 7); `--all-projects` and `--maven-aggregate-project` are mutually exclusive; Docker action has no `working-directory` input, so use `--file=` or the `snyk/actions/setup` + CLI path for subdirectory scans.

6. **Fork PRs:** secrets are not passed to forked PRs, so a token-based Snyk step fails there (F3 item 3); use `if: github.event.pull_request.head.repo.full_name == github.repository` or accept the failure.

7. **Plan-number inconsistency:** "5 projects" in pricing snapshots vs 10,000 Projects/Organization in Snyk docs (F1 item 3) — neither is a practical constraint for one repo, but the marketing figure should not be quoted as verified.

## Options (facts/trade-offs only)

- **A — Snyk Free via `snyk/actions/maven@v1` + `SNYK_TOKEN`.** One free Snyk account, one repo secret, no GitHub App, no paid plan; runs on `ubuntu-latest` with Java 17; public-repo scans do not consume test quota. Trade-offs: third-party account and source/dependency metadata upload (F4), fork-PR secret limitation, deprecated-@master drift in docs, triage of findings.
- **B — GitHub-native stack** (Dependabot + dependency review + CodeQL default setup). Free on public repos, zero new secrets/accounts, no third-party data upload. Trade-offs: no Snyk-specific remediation UI, CodeQL does not do SCA beyond the dependency graph, dependency review is PR-only.
- **C — OSV-Scanner CLI in Actions.** Free, open source, supports Maven and offline mode, no account; sends only package metadata to OSV.dev/deps.dev. Trade-offs: no hosted UI/history unless results are uploaded as SARIF, no fix PRs.
- **D — Secure Developer Program application.** Full entitlements with no usage limits for qualifying community OSS, but requires application, README backlink, and co-branding permission (<https://snyk.io/open-source/>). Not needed for one public repo.

## Recommendation

None: this read-only task excludes the final implementation decision. For a future decision, the evidence-backed framing is: **a free Snyk account + one repo secret `SNYK_TOKEN` is sufficient** to run `snyk/actions/maven` on this public repo; no paid plan and no Snyk GitHub App installation are required for that CLI path, and the published test limits apply only to private repositories. If the goal is "security scanning with no new account or secret at all", the GitHub-native options in F5 already cover SCA alerts, PR dependency diff, and SAST for free on a public repo.

Evidence that would change this framing: (1) the repo becomes private or internal (test limits and GHAS requirements then apply); (2) a requirement for Snyk-managed PR checks/UI-import (needs the GitHub App, F4 item 1); (3) a policy forbidding upload of manifests/dependency graphs or source to a third party (F4 items 2-3); (4) Snyk changing Free-plan terms or the published project/test limits; (5) verified need for a specific Snyk CLI feature unavailable in the pinned `v1` action (use `snyk/actions/setup` + CLI instead).

## Open questions

1. Does the user want a Snyk account at all, or only "some vulnerability scanning"? If the latter, F5 options need no secret.
2. Pin `@v1`/`@v1.0.0` or follow Snyk docs' `@master`? Pinned is more reproducible; `@master` is what official examples show.
3. Should findings go to the GitHub Security tab via `upload-sarif@v4` with `security-events: write` and `continue-on-error: true`, or stay in the workflow log?
4. Will this repo ever become private? That activates test quotas and GHAS requirements for SARIF.
5. Unresolved marketing/doc discrepancy: "5 projects" (pricing snapshots) vs 10,000 Projects/Organization (Snyk docs).
6. No published Snyk CLI/API rate limit was found; confirm with Snyk support if high-frequency scheduled scans are planned.
7. Whether the user qualifies for the Secure Developer Program (community, non-corporate project) if "free for open source" was the intent.
