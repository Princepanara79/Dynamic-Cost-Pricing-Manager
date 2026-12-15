FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY prisma ./prisma
RUN npx prisma generate

FROM builder AS migrate
CMD ["npx", "prisma", "migrate", "deploy"]

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
COPY --from=builder /app/node_modules ./node_modules
# Remove Prisma CLI & migration-only packages from runtime image
RUN rm -rf /app/node_modules/prisma /app/node_modules/@prisma/config /app/node_modules/effect /app/node_modules/deepmerge-ts
COPY --from=builder /app/package*.json ./
COPY src ./src
COPY assets ./assets
RUN chown -R appuser:appgroup /app
USER appuser
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/api/health/live || exit 1
CMD ["node", "src/index.js"]
