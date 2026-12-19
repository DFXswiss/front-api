FROM arm64v8/node:24.24.0-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
COPY packages/core ./packages/core
RUN npm ci
COPY src ./src
RUN npm run build

# Runtime stage: only production dependencies and the compiled dist/ of the first (build) stage.
FROM arm64v8/node:24.24.0-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
RUN npm ci --omit=dev
COPY --from=0 /app/packages/core/dist ./packages/core/dist
COPY --from=0 /app/dist ./dist
COPY config/features ./config/features
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/main.js"]
