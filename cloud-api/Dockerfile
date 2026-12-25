FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

EXPOSE 4000
ENV PORT=4000

CMD ["npx", "tsx", "server.ts"]
