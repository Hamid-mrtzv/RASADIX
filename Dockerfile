FROM node:24.24.0-alpine AS base
WORKDIR /app
RUN npm install --global pnpm@12.21.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS production-deps
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json prisma.config.ts ./
COPY prisma ./prisma
COPY contracts ./contracts
COPY src ./src
COPY adapters ./adapters
RUN pnpm build

# Applies migrations, then exits. Needs the Prisma CLI, which the app does not.
FROM build AS migrate
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM node:24.24.0-alpine AS app
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# A new volume mounted here starts with this owner. Only the collector uses it.
RUN install -d -o node -g node /state
USER node
EXPOSE 3100
HEALTHCHECK --interval=5s --timeout=5s --start-period=10s CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3100/live"]
CMD ["node", "dist/src/main.js"]
