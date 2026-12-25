# Clothing store
Needs Node.js 24 or newer.

    npm install
    ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='choose-a-long-one' npm start

Windows PowerShell:

    $env:ADMIN_EMAIL="you@example.com"; $env:ADMIN_PASSWORD="choose-a-long-one"; npm start

Open http://localhost:3000 and log in with those details to see the Admin link.
Data is saved in store.db. Payment is cash on delivery.
Before going live: use HTTPS, set NODE_ENV=production and add login rate limiting.
