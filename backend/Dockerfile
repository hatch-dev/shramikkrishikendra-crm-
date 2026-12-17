# Shramik CRM API + worker image (same image, different command).
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# prisma generate only reads the schema; the URL is a placeholder so prisma.config.ts resolves.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npx prisma generate \
 && npx nest build \
 && npm prune --omit=dev --no-audit --no-fund \
 && npm install --no-save --no-audit --no-fund prisma@7.10.1

FROM node:26-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN useradd --system --uid 10001 --home /app crm && mkdir -p /app/storage && chown crm /app/storage
COPY --from=build /app/package.json /app/prisma.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
USER crm
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Apply pending migrations, then start the API. The worker service overrides this command.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]
