import fs from 'fs';
import path from 'path';

// Every container a workflow starts is a Docker Official Image from Amazon ECR Public, pinned by digest, and
// docs/CI_CONTAINER_IMAGES.md records exactly the references the workflows use. A tag alone, Docker Hub, a
// docker:// action or a registry sign-in is reported. Read from the files themselves.
const ROOT = path.join(__dirname, '..');
const WF_DIR = path.join(ROOT, '.github', 'workflows');
const DOC_PATH = path.join(ROOT, 'docs', 'CI_CONTAINER_IMAGES.md');

const PINNED = /^public\.ecr\.aws\/docker\/library\/[a-z0-9._-]+:[\w.-]+@sha256:[0-9a-f]{64}$/;
const DOC_REF = /public\.ecr\.aws\/docker\/library\/[a-z0-9._-]+:[\w.-]+@sha256:[0-9a-f]{64}/g;

function readWorkflows(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(WF_DIR).filter((n) => /\.ya?ml$/.test(n)).sort()) out[f] = fs.readFileSync(path.join(WF_DIR, f), 'utf8');
  return out;
}

/** `image:` and inline `container:` values, comments ignored. */
function imagesIn(yaml: string): string[] {
  return [...yaml.matchAll(/^[ \t]*(?:image|container):[ \t]*['"]?([^\s'"#]+)/gm)].map((m) => m[1]);
}

/** What is wrong with the workflows' container images and their record; empty when it is right. */
function imageProblems(workflows: Record<string, string>, doc: string): string[] {
  const problems: string[] = [];
  const used = new Set<string>();
  for (const [file, yaml] of Object.entries(workflows)) {
    const code = yaml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    for (const ref of imagesIn(code)) {
      used.add(ref);
      if (!PINNED.test(ref)) problems.push(`${file}: ${ref} is not an ECR Public Docker Official Image pinned by digest`);
    }
    if (/docker:\/\//.test(code)) problems.push(`${file}: a docker:// action pulls an image the record does not hold`);
    if (/docker\s+login|docker\/login-action/.test(code)) problems.push(`${file}: signs in to a registry; CI pulls without credentials`);
  }
  const recorded = new Set(doc.match(DOC_REF) || []);
  for (const ref of used) if (PINNED.test(ref) && !recorded.has(ref)) problems.push(`${ref} is used but not recorded in docs/CI_CONTAINER_IMAGES.md`);
  for (const ref of recorded) if (!used.has(ref)) problems.push(`${ref} is recorded but no workflow uses it`);
  return problems;
}

describe('CI container images: official, from ECR Public, pinned by digest, and recorded', () => {
  const workflows = readWorkflows();
  const doc = fs.readFileSync(DOC_PATH, 'utf8');

  it('every workflow image is pinned and recorded, and nothing else pulls from a registry', () => {
    expect(imageProblems(workflows, doc)).toEqual([]);
  });

  it('the services keep their versions: PostgreSQL 16 in each job that had it, Redis 7 in validate', () => {
    const ci = imagesIn(workflows['ci.yml']);
    expect(ci.filter((r) => r.startsWith('public.ecr.aws/docker/library/postgres:16-alpine@sha256:'))).toHaveLength(2);
    expect(ci.filter((r) => r.startsWith('public.ecr.aws/docker/library/redis:7-alpine@sha256:'))).toHaveLength(1);
    expect(ci).toHaveLength(3);
  });

  it('(control) a tag alone, Docker Hub, a dropped digest, a docker:// action, a sign-in and a stale record are each reported', () => {
    const ci = workflows['ci.yml'];
    const pg = imagesIn(ci).find((r) => r.includes('/postgres:'))!;
    const swap = (next: string) => ({ ...workflows, 'ci.yml': next });
    const has = (problems: string[], text: string) => expect(problems.some((p) => p.includes(text))).toBe(true);

    has(imageProblems(swap(ci.replace(pg, 'postgres:16-alpine')), doc), 'postgres:16-alpine is not an ECR Public');
    has(imageProblems(swap(ci.replace(pg, pg.replace('public.ecr.aws/docker/library/', 'docker.io/library/'))), doc), 'docker.io/library/postgres');
    has(imageProblems(swap(ci.replace(pg, pg.split('@')[0])), doc), 'is not an ECR Public Docker Official Image pinned by digest');
    has(imageProblems(swap(ci + '\n      - uses: docker://alpine:3\n'), doc), 'docker:// action');
    has(imageProblems(swap(ci + '\n      - run: docker login ghcr.io\n'), doc), 'signs in to a registry');
    has(imageProblems(workflows, doc.split(pg).join(pg.replace(/[0-9a-f]{8}$/, '00000000'))), 'is used but not recorded');
    has(imageProblems(workflows, doc + '\n`public.ecr.aws/docker/library/redis:6-alpine@sha256:' + '0'.repeat(64) + '`\n'), 'is recorded but no workflow uses it');
  });
});
