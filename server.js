const express = require('express');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const PI_API_KEY = process.env.PI_API_KEY;
const PI_API_URL = 'https://api.minepi.com/v2';

// Health check route
app.get('/', (req, res) => {
  res.send('Pioneer Digital Market Backend is running.');
});

// Pi Network Payment Approve
app.post('/api/payments/approve', async (req, res) => {
  const { paymentId } = req.body;
  if (!paymentId) return res.status(400).json({ error: 'paymentId is required' });

  try {
    const response = await axios.post(
      `${PI_API_URL}/payments/${paymentId}/approve`,
      {},
      { headers: { Authorization: `Key ${PI_API_KEY}` } }
    );
    res.json({ success: true, data: response.data });
  } catch (error) {
    res.status(500).json({ error: 'Payment approval failed', details: error.message });
  }
});

// Pi Network Payment Complete (with 15% platform commission)
app.post('/api/payments/complete', async (req, res) => {
  const { paymentId, txid, amount } = req.body;
  if (!paymentId || !txid) return res.status(400).json({ error: 'paymentId and txid are required' });

  const totalAmount = Number(amount) || 0;
  const commission = Number((totalAmount * 0.15).toFixed(4));
  const creatorShare = Number((totalAmount - commission).toFixed(4));

  try {
    const response = await axios.post(
      `${PI_API_URL}/payments/${paymentId}/complete`,
      { txid },
      { headers: { Authorization: `Key ${PI_API_KEY}` } }
    );
    res.json({ success: true, commission, creatorShare, data: response.data });
  } catch (error) {
    res.status(500).json({ error: 'Payment completion failed', details: error.message });
  }
});
app.post('/api/admin/login', (req, res) => {
  if (req.body.pin === process.env.ADMIN_PIN) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false });
  }
});
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

