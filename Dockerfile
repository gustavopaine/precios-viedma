# Imagen simple para desplegar en Fly.io (ver ROADMAP Fase 5). node:20-slim
# (Debian) en vez de alpine: better-sqlite3 trae binarios nativos
# precompilados para glibc, evita depender de toolchain de compilación en
# la imagen (que alpine/musl a veces necesita si no hay binario prebuild).
FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "server/index.js"]
