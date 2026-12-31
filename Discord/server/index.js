import dotenv from 'dotenv';
import express from 'express';

dotenv.config({ path: '.env' });

const app = express();
const port = Number(process.env.PORT) || 3001;

app.use(express.json());

app.post('/api/token', async (req, res) => {
  const { code } = req.body ?? {};
  if (!code || typeof code !== 'string') {
    res.status(400).json({ error: 'Missing OAuth code.' });
    return;
  }

  const clientId = process.env.VITE_DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    res.status(500).json({
      error: 'Server is missing VITE_DISCORD_CLIENT_ID or DISCORD_CLIENT_SECRET.',
    });
    return;
  }

  try {
    const response = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
      }),
    });

    const data = await response.json();
    if (!response.ok || !data.access_token) {
      res.status(response.status || 500).json({
        error: 'Failed to exchange Discord OAuth code.',
        details: data,
      });
      return;
    }

    res.json({ access_token: data.access_token });
  } catch (err) {
    console.error('OAuth token exchange error:', err);
    res.status(500).json({ error: 'Internal server error during token exchange.' });
  }
});

app.listen(port, () => {
  console.log(`Discord Activity token server listening on http://localhost:${port}`);
});
