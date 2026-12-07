# Desk server (quotes + reads + keeper). Runs on any container host: Render, Fly, a VPS.
# Secrets are never baked in — they come from the host's environment at run time.
FROM node:22-slim

WORKDIR /app

# Install dependencies against the lockfile first so this layer caches.
COPY package.json package-lock.json ./
RUN npm ci

# App source. .dockerignore keeps node_modules, .env and data/ out of the image.
COPY . .

# The host sets PORT; default matches .env.example for local `docker run`.
ENV PORT=8790
EXPOSE 8790

# tsx runs the TypeScript entrypoint directly (it is a dependency, installed above).
CMD ["npm", "start"]
