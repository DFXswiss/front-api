FROM arm64v8/node:24.24.0-alpine
WORKDIR /app
COPY package.json package-lock.json server.js features.js ./
COPY wallet-login-metrics.js ./
COPY config/features ./config/features
RUN npm ci --omit=dev
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
