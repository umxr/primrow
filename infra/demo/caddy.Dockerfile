# Caddy with the documentation site. Build it from the folder docs:
# docker build -f infra/demo/caddy.Dockerfile docs
# This image has Jekyll and all its plugins at fixed versions. It exists only for amd64.
FROM --platform=linux/amd64 ghcr.io/actions/jekyll-build-pages:v1.0.13@sha256:6791ebfd912185ed59bfb5fb102664fa872496b79f87ff8b9cfba292a7345041 AS build
# Without the name of the repository, the build stops.
ENV JEKYLL_ENV=production PAGES_REPO_NWO=umxr/primrow
COPY . /docs
# The build gets the theme from GitHub. One fault of the network must not stop a release.
RUN cd "$BUNDLE_APP_CONFIG" && for wait in 5 15 0; do \
    bin/github-pages build --source /docs --destination /site && exit; sleep "$wait"; \
  done; exit 1

# Only the files, so that CI can examine them: add --target site --output _site
FROM scratch AS site
COPY --from=build /site /

FROM caddy:2
COPY --from=site / /srv/docs
