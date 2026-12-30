ARG NODE=node:22.24.0-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
# The bundle is portable JS. Only the build machine runs esbuild.
FROM --platform=$BUILDPLATFORM ${NODE} AS build
WORKDIR /build
COPY package.json package-lock.json ./
COPY worker/package.json worker/package-lock.json worker/
RUN npm ci --ignore-scripts --no-audit --no-fund && \
    npm ci --prefix worker --omit=dev --ignore-scripts --no-audit --no-fund
COPY src/ src/
COPY worker/ worker/
RUN npm run build:server --prefix worker && \
    mkdir -p -m 0700 /volume/data && \
    printf '%s\n' '#!/bin/sh' 'exec node /app/server.mjs "$@"' > staple-sync && chmod 755 staple-sync

FROM ${NODE}
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/vpetkovic/staple-tracker" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION"
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data WORKER_COMMIT=$REVISION
COPY --from=build /build/worker/dist/ /app/
COPY --from=build /build/staple-sync /usr/local/bin/staple-sync
COPY --from=build --chown=1000:1000 /volume/ /
VOLUME ["/data"]
USER 1000:1000
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/v1/capabilities').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["staple-sync"]
