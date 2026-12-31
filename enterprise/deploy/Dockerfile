# GIS Pro Enterprise in a container. Build from the enterprise folder:
#   docker build -f deploy/Dockerfile -t gispro-enterprise .
#   docker run -p 8790:8790 -v gispro-data:/data gispro-enterprise
# Keep /data on a volume that's backed up: it holds the members, content and settings.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production GISPRO_DATA=/data
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY seed ./seed
COPY package.json ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8790
# behind a proxy or load balancer that terminates HTTPS, add --trust-proxy
CMD ["node", "server/server.mjs", "--host", "0.0.0.0", "--port", "8790", "--data", "/data"]
