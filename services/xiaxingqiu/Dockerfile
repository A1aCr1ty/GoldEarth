# 虾星球网页版 - 生产镜像（多阶段：Vite 构建前端 → 运行时只带产物）

# ---- 构建阶段：编译 React/TS 前端 ----
FROM node:22-alpine AS builder
WORKDIR /app

# 前端依赖（含 devDependencies：vite / typescript）
COPY package.json package-lock.json ./
# postinstall 跑 scripts/fetch-ocr-assets.mjs（幂等补齐 OCR 资产），必须先于 npm ci 拷入；
# 此时 public/ 尚未拷入、资产缺失时脚本只警告不阻断，真正带资产的是后面的 COPY public
COPY scripts ./scripts
RUN npm ci && npm cache clean --force

# 构建配置文件名是 vite.config.mts（不是 .ts），写错会导致 vite 用默认 outDir=dist
COPY vite.config.mts tsconfig.json index.html ./
COPY src ./src
# public/ 含 OCR 自托管资源（public/ocr：PP-OCRv5 模型 tar；public/ort：ONNX Runtime wasm），
# 构建时由 Vite 原样复制进 dist/
COPY public ./public

# 产物输出到 /app/dist（vite.config.mts 里 outDir: 'dist'）
RUN npm run build

# ---- 运行阶段 ----
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

# 只装运行时依赖（express 等）。--ignore-scripts：跳过 postinstall
# （scripts/ 不进运行时镜像，也不该在运行层里下载 50MB OCR 模型）；
# 运行时依赖全部是预构建产物，无需任何 install 脚本
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY server.js ./
# 前端构建产物落到 dist/，由 server.js 的 express.static(__dirname/dist) 托管
COPY --from=builder /app/dist ./dist

USER node
EXPOSE 3000
CMD ["node", "server.js"]
