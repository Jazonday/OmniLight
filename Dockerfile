# OmniLight en conteneur.
#   config.json : monté en lecture seule dans /app/config.json
#   données     : volume monté dans /app/data (favoris, programmes, musique, dessins)
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    ML_DATA_DIR=/app/data \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY hub ./hub
COPY public ./public
COPY shared ./shared

# L'utilisateur « node » (uid 1000) doit pouvoir écrire dans le dossier de données.
RUN mkdir -p /app/data && chown node:node /app/data
USER node

EXPOSE 3000
CMD ["node", "server.js"]
