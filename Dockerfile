# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json tsconfig.build.json nest-cli.json ./
# generate não conecta ao banco; a URL só precisa existir para o prisma.config.ts
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
# CHECKPOINT_DISABLE e PRISMA_HIDE_UPDATE_MESSAGE: a CLI do Prisma não consulta a rede
# por telemetria nem por avisos de versão (o container não precisa de internet para subir).
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts evita o postinstall do projeto (prisma generate), mas o motor de
# migrations do Prisma é um binário baixado por um script do @prisma/engines: baixa-o
# AQUI, no build. Sem isso ele seria baixado na primeira subida do container, pela
# internet, e a imagem não rodaria com o sistema de arquivos somente leitura.
RUN npm ci --omit=dev --ignore-scripts \
 && npm rebuild @prisma/engines \
 && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY prisma ./prisma
COPY prisma.config.ts ./
# A especificação OpenAPI é servida em /docs (se DOCS_ENABLED=true) e lida de dist/../docs.
COPY docs/openapi.yaml ./docs/openapi.yaml
RUN chown -R node:node /app
USER node
EXPOSE 3000
# Aplica as migrations e sobe a API. Usa o binário local do Prisma (sem npx, que
# grava cache em disco e consulta a rede).
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/main.js"]
