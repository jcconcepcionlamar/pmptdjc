FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache chromium ttf-dejavu
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
ENV HOST=0.0.0.0 PORT=3080
USER node
EXPOSE 3080
CMD ["node", "server.js"]
