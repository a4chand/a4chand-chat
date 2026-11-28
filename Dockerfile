FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# uploads/ holds user media served by the server.
# On Railway, attach a Volume mounted at /app/uploads so media survives redeploys.
RUN mkdir -p /app/uploads
EXPOSE 3000
CMD ["node", "server.js"]
