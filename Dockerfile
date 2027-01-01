FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY sql ./sql
COPY public ./public
COPY assets ./assets
USER node
CMD ["node", "src/index.ts"]
