# Serviço online do StructCraft: analisa repositórios públicos do GitHub e expõe o MCP em /mcp.
# Funciona em qualquer host de containers (Render, Koyeb, Back4app, Cloud Run, Fly…).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production \
    PORT=10000 \
    STRUCTCRAFT_MAX_FILES=2500 \
    STRUCTCRAFT_MAX_MB=80
USER node
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# 512 MB no plano gratuito: deixa folga para o git e o sistema
CMD ["node", "--max-old-space-size=400", "dist/cli/main.js", "serve", "--host", "0.0.0.0"]
