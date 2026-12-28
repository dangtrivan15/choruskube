# Stage 1: Build. BUILD_BASE defaults to the stock Node image (the published build passes
# nothing); e2e overrides it to a warm dev base whose npm cache is pre-baked at NPM_CONFIG_CACHE
# below, so a from-scratch install reuses it with no downloads. On the default base that cache
# starts empty (cold), unchanged from before. USER root so the build can write its workdir on
# either base (the warm base ends as a non-root user).
ARG BUILD_BASE=node:22-alpine
FROM ${BUILD_BASE} AS build
USER root
ENV NPM_CONFIG_CACHE=/home/agent/.npm
WORKDIR /app
COPY package.json package-lock.json ./
# Retry transient registry network resets (ECONNRESET) — generic, no registry host pinned.
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=10000 --fetch-retry-maxtimeout=120000
COPY . .
RUN npm run build

# Stage 2: Serve with nginx
FROM nginx:alpine AS production

# Install gettext for envsubst
RUN apk add --no-cache gettext

COPY --from=build /app/dist /usr/share/nginx/html
COPY src/config.js.template /config.js.template

COPY nginx-default.conf /etc/nginx/conf.d/default.conf
COPY nginx-spa-locations.conf /etc/nginx/snippets/spa-locations.conf

EXPOSE 80

# API_BASE_URL must be the API's full address: this image relays nothing, so a relative one reaches only these files.
CMD ["/bin/sh", "-c", "envsubst < /config.js.template > /usr/share/nginx/html/config.js && exec nginx -g 'daemon off;'"]
