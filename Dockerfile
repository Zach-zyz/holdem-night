FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production
# A hosted server is reachable by others: never use a personal Claude login there.
ENV PUBLIC_MODE=1
EXPOSE 3001
CMD ["npm", "start"]
