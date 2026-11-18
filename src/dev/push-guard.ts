/**
 * Secret check before `npm run push` (scripts/push.ts) sends commits to GitHub.
 *
 * What to look for comes from the owner's local .env, so no secret is ever
 * written into this repository: a value is only searched for, never stored or
 * printed. Values that also appear in the committed example files are
 * placeholders, not secrets, and are skipped.
 *
 * Every commit that is about to be pushed is scanned, not only the final
 * result: a password added in one commit and removed in the next is still in
 * the history GitHub receives.
 */

export type Needle =
  | { kind: 'secret'; label: string; value: string }
  | { kind: 'address'; label: string; local: string; domain: string };

export type Finding = { commit: string; file: string; line: number; label: string };

/** Variable names whose values are secrets. */
const SECRET_NAME = /(PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)$/;
/** Shorter values are too likely to appear by chance (and are weak anyway). */
const MIN_SECRET_LENGTH = 8;
/** Documentation domains (RFC 2606/6761) and local names: never private. */
const PLACEHOLDER_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;

/** Patterns that are secrets wherever they appear, even if .env does not hold them. */
const GENERIC_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: 'kunci API berbentuk sk-…', pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { label: 'token GitHub', pattern: /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/ },
  { label: 'kunci privat', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/** Files that must never be pushed, whatever they contain. */
export function findForbiddenFiles(paths: string[]): string[] {
  return paths.filter((file) => {
    const name = file.split('/').pop() ?? file;
    if (name === '.env') return true;
    if (name.startsWith('.env.') && !name.endsWith('.example')) return true;
    return /\.(pem|key|p12|pfx)$/i.test(name) || name === 'id_rsa' || name === 'id_ed25519';
  });
}

export function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    let value = line.slice(equals + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

/**
 * Builds the list of things to look for from the local .env text.
 * `exampleTexts` are the committed example files: a value found there is a
 * placeholder and is not looked for.
 */
export function needlesFromEnv(envText: string, exampleTexts: string[]): Needle[] {
  const inExamples = (value: string): boolean => exampleTexts.some((text) => text.includes(value));
  const needles: Needle[] = [];
  const seen = new Set<string>();

  for (const [key, value] of parseEnv(envText)) {
    if (value === '') continue;

    const secrets: string[] = [];
    if (SECRET_NAME.test(key)) secrets.push(value);
    // A password inside a connection string: scheme://user:password@host
    const urlPassword = /^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:([^@\s]+)@/i.exec(value)?.[1];
    if (urlPassword) secrets.push(urlPassword);
    for (const secret of secrets) {
      if (secret.length < MIN_SECRET_LENGTH || inExamples(secret) || seen.has(`s:${secret}`)) continue;
      seen.add(`s:${secret}`);
      needles.push({ kind: 'secret', label: `nilai ${key} dari .env`, value: secret });
    }

    for (const part of value.split(/[,;\s]+/)) {
      const address = part.trim().toLowerCase();
      if (!EMAIL.test(address) || inExamples(address)) continue;
      const at = address.lastIndexOf('@');
      const local = address.slice(0, at).replace(/\+.*$/, '');
      const domain = address.slice(at + 1);
      if (PLACEHOLDER_DOMAIN.test(domain) || seen.has(`a:${local}@${domain}`)) continue;
      seen.add(`a:${local}@${domain}`);
      needles.push({ kind: 'address', label: `alamat email dari ${key} di .env`, local, domain });
    }
  }
  return needles;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * An address is found with or without a +tag, and also when its domain was
 * shortened to "…" or "..." (as reports sometimes do), because the account
 * name alone is still private.
 */
function addressPattern(local: string, domain: string): RegExp {
  return new RegExp(
    `(?<![A-Za-z0-9._%+-])${escapeRegex(local)}(\\+[A-Za-z0-9._-]*)?@(${escapeRegex(domain)}|…|\\.\\.\\.)`,
    'i',
  );
}

/**
 * Scans the output of
 *   git log -p -U0 --no-color --format=%x01%h <range>
 * and reports every ADDED line that contains a needle or a generic secret
 * pattern. The secret itself is never part of a finding.
 */
export function scanPatches(patchText: string, needles: Needle[]): Finding[] {
  const checks = [
    ...needles.map((needle) => ({
      label: needle.label,
      test:
        needle.kind === 'secret'
          ? (line: string) => line.includes(needle.value)
          : ((pattern: RegExp) => (line: string) => pattern.test(line))(addressPattern(needle.local, needle.domain)),
    })),
    ...GENERIC_PATTERNS.map(({ label, pattern }) => ({ label, test: (line: string) => pattern.test(line) })),
  ];

  const findings: Finding[] = [];
  let commit = '';
  let file = '';
  let line = 0;
  for (const raw of patchText.split('\n')) {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (text.startsWith('\u0001')) {
      commit = text.slice(1).trim();
      file = '';
      continue;
    }
    if (text.startsWith('+++ ')) {
      file = text === '+++ /dev/null' ? '' : text.slice(4).replace(/^b\//, '');
      continue;
    }
    if (text.startsWith('@@')) {
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 0);
      continue;
    }
    if (!file || !text.startsWith('+')) continue;
    const added = text.slice(1);
    for (const check of checks) {
      if (check.test(added)) findings.push({ commit, file, line, label: check.label });
    }
    line += 1;
  }
  return findings;
}
