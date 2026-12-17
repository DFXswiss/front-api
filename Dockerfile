FROM arm64v8/node:24.24.0-alpine
WORKDIR /app
COPY package.json package-lock.json server.js features.js ./
COPY config/features ./config/features
RUN npm ci --omit=dev
# The commit the image is built from (the image workflows pass github.sha):
# /version reports it, and the label lets the deployment environment read it.
ARG GIT_COMMIT=""
ENV GIT_COMMIT=${GIT_COMMIT}
LABEL org.opencontainers.image.revision=${GIT_COMMIT}
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
