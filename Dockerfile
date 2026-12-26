FROM oven/bun:1-alpine AS base
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY . .

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV DATABASE_TYPE=sqlite
ENV SQLITE_PATH=/app/data/paywall.sqlite
ENV BOT_WEBHOOK_PORT=4000

EXPOSE 4000

CMD ["bun", "run", "index.ts"]
