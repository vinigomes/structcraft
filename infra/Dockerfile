# Imagem das duas Lambdas do structcraft online (web e análise). Contexto: raiz do repositório.
# O comando de cada Lambda vem do CDK (dist/cli/web.mjs ou dist/cli/worker.mjs).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY infra/package.json infra/package-lock.json ./infra/
RUN cd infra && npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build:app && node infra/scripts/bundle-runtime.mjs

FROM public.ecr.aws/awsguru/aws-lambda-adapter:1.0.1 AS adapter

FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=adapter /lambda-adapter /opt/extensions/lambda-adapter
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/dist/app/index.html ./dist/app/index.html
COPY --from=build /app/dist/cli/web.mjs /app/dist/cli/worker.mjs ./dist/cli/
ENV NODE_ENV=production
USER node
CMD ["node", "dist/cli/web.mjs"]
