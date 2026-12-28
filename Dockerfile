FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir /app/data && chown node:node /app/data
COPY --chown=node:node *.mjs ./
COPY --chown=node:node public/ ./public/
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3180
EXPOSE 3180
CMD ["node","server.mjs"]
