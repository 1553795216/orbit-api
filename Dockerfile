FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir /app/data && chown node:node /app/data
COPY package.json pnpm-lock.yaml ./
RUN npm install --global pnpm@11.25.0
RUN --mount=type=cache,target=/pnpm/store pnpm install --prod --frozen-lockfile --ignore-scripts --store-dir=/pnpm/store --network-concurrency=2 --fetch-retries=5 --fetch-retry-mintimeout=1000 --fetch-retry-maxtimeout=5000
COPY --chown=node:node *.mjs postgres.sql ./
COPY --chown=node:node public/ ./public/
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3180
EXPOSE 3180
CMD ["node","server.mjs"]
