FROM node:26.15.1-bookworm-slim AS worker
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .

CMD ["./node_modules/.bin/tsx", "scripts/temporal-worker.ts"]

FROM worker AS app
RUN npm run build

CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0"]
