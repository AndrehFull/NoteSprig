# The web build is architecture-independent: run it once on the builder's native platform,
# then assemble the runtime (server dependencies such as sharp) for each target platform.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
# The optional embedding runtime ships its CPU binaries; never fetch GPU add-ons during install.
ENV ONNXRUNTIME_NODE_INSTALL=skip
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4317 NOTESPRIG_VAULT=/data/vault TRUST_PROXY=1
WORKDIR /app
COPY server/package.json server/package-lock.json ./
ENV ONNXRUNTIME_NODE_INSTALL=skip NOTESPRIG_MODELS_DIR=/data/models
# Keep only the onnxruntime binary for this image's platform (the others are about 200 MB).
RUN npm ci --omit=dev \
 && arch="$(node -p process.arch)" \
 && if [ -d node_modules/onnxruntime-node/bin ]; then find node_modules/onnxruntime-node/bin -mindepth 3 -maxdepth 3 -type d ! -path "*/linux/${arch}" -exec rm -rf {} +; fi \
 && npm cache clean --force \
 && mkdir -p /data/vault /data/models && chown -R node:node /app /data
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node branding.json ./branding.json
COPY --chown=node:node LICENSE ./LICENSE
COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node scripts/backup.mjs ./scripts/backup.mjs
USER node
EXPOSE 4317
CMD ["node", "server/index.mjs"]
