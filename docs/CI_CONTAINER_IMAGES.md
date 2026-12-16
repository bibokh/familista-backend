# CI container images

The required CI jobs run their databases as GitHub Actions service containers.
This page records where those images come from, how their digests were
verified, how to update them and how to roll back. `tests/ci-container-images.unit.test.ts`
keeps this page and `.github/workflows/ci.yml` in agreement.

## Why the images come from Amazon ECR Public

On 2026-12-16 Docker Hub refused anonymous pulls of `postgres:16-alpine` from
GitHub-hosted runners ("authentication required - incorrect username or
password", then `429` from `auth.docker.io`). Every required check that starts a
service failed before a single test ran, on `main` and on pull requests alike,
and a re-run failed the same way. The workflow holds no Docker credentials and
should not need any.

Docker, Inc. publishes the same Docker Official Images to Amazon ECR Public
under `public.ecr.aws/docker/library/…`
([Docker](https://www.docker.com/blog/news-from-aws-reinvent-docker-official-images-on-amazon-ecr-public/),
[AWS](https://aws.amazon.com/blogs/containers/docker-official-images-now-available-on-amazon-elastic-container-registry-public)).
Pulling from there needs no account, no credentials and no subscription.

## The images

| Service | Jobs | Reference | Contents |
| --- | --- | --- | --- |
| PostgreSQL | `validate`, `browser-proof` (both shards) | `public.ecr.aws/docker/library/postgres:16-alpine@sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585` | PostgreSQL 16.16, Alpine 3.25.1 |
| Redis | `validate` | `public.ecr.aws/docker/library/redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` | Redis 7.4.12, Alpine 3.22.8 |

The tags, the majors (PostgreSQL 16, Redis 7), the environment, the ports and
the health checks are the ones CI used before; only the registry changed, and a
digest now fixes the exact build. A tag alone moved to each new patch release
without a commit; the digest makes every run use the same bytes until somebody
changes it here and in the workflow together.

Each digest is the image index, which lists every platform. GitHub's
`ubuntu-latest` runners are `linux/amd64`, and both indexes carry that platform:

| Image | `linux/amd64` manifest |
| --- | --- |
| PostgreSQL | `sha256:a21b89cba8b1d2fde2c32d6bf5b50d540ab370ac05e93dfc63ad36a8893341ae` |
| Redis | `sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446` |

## How the digests were verified

A digest names content, not a publisher: a pull by digest either receives those
exact bytes or fails. So the image is the official one when the digest is the one
Docker published. Each digest was checked against an independent source:

| Image | ECR Public | Docker Hub | `docker-library/repo-info` |
| --- | --- | --- | --- |
| PostgreSQL | `32d89e53…` | `32d89e53…` | `32d89e53…` |
| Redis | `7f7d30b7…` | refused (Docker Hub rate limit) | `7f7d30b7…` |

`docker-library/repo-info` is the Docker Official Images project's own record of
what it published (`repos/<image>/remote/<tag>.md`). It also lists the platforms
and the versions recorded above.

## Limits, and what happens when one is reached

Amazon ECR Public documents, for unauthenticated pulls, a rate of 1 pull per
second per Region and 500 GB of data a month, neither adjustable
([quotas](https://docs.aws.amazon.com/AmazonECR/latest/public/public-service-quotas.html)).
A CI run pulls PostgreSQL three times (once per job) and Redis once.

A refused pull fails the job, loudly, as it did with Docker Hub. There is no
fallback to another registry and no retry loop in the workflow. The runner's own
attempts are all there is: three pulls, backing off about 5 and then about 10
seconds, then the job fails (seen in the 2026-12-16 failure). A silent fallback would let a run use an
image nobody chose; a failed check is the honest result, and the remedies below
are deliberate changes.

If ECR Public starts refusing CI, the options, each a change for Owner approval:

1. Authenticated pulls through an AWS account. They have higher limits, but they
   need a credential in CI, and that is a new secret.
2. Go back to Docker Hub with the same digest (see Rollback), if Docker Hub is
   serving again.

## Updating a digest

Update when a PostgreSQL 16 or Redis 7 patch release, or an Alpine security fix,
is wanted. Check at least monthly. Never change the major here: a PostgreSQL
major is tied to the client CI installs (`tests/backup-runner.unit.test.ts`).

1. Read the new index digest from ECR Public. A `HEAD` request returns only
   headers and is cheap:

   ```bash
   TOKEN=$(curl -s https://public.ecr.aws/token/ | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')
   ```

   ```bash
   curl -sI -H "Authorization: Bearer $TOKEN" -H 'Accept: application/vnd.oci.image.index.v1+json' https://public.ecr.aws/v2/docker/library/postgres/manifests/16-alpine | grep -i docker-content-digest
   ```

2. Confirm the same digest in `docker-library/repo-info`
   (`repos/postgres/remote/16-alpine.md` or `repos/redis/remote/7-alpine.md`),
   and read the versions and the `linux/amd64` manifest there.
3. Change the reference in `.github/workflows/ci.yml` (every job that uses it)
   and in both tables on this page, in one commit.
4. Open a pull request: the required checks start the new image and prove it.

## Rollback

Revert the commit that changed the image. To leave ECR Public and pull the very
same bytes from Docker Hub instead, keep the digest and drop the registry:
`postgres:16-alpine@sha256:32d89e53…`. The index digest is identical on both
registries. Never remove the digest to make a pull work.

## Other Docker Hub dependencies, not changed here

- `scripts/restore-drill/Dockerfile` builds the weekly restore drill's runner
  from `node:20-bookworm@sha256:8f693eaa…` and `postgres:18-bookworm@sha256:afc7e2d4…`,
  both pinned by digest. Both digests are also on ECR Public. The drill accepts
  only a server image written as `postgres:18-…@sha256:…`
  (`scripts/restore-drill-ci.js`), so moving it changes that check and its tests.
  That is a separate change.
- `docker-compose.yml` (`postgres:16-alpine`) is for local development, not CI.
- `Dockerfile` (`node:20-bookworm-slim`) is not built by CI. Render runs the
  service on its native Node runtime (`render.yaml`).
