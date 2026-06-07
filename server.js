const express = require('express');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.static('public'));

// Veri dosyaları
const DATA_DIR = path.join(__dirname, 'data');
const BOTS_FILE = path.join(DATA_DIR, 'bots.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);

// Veri okuma/yazma
function readBots() {
    try {
        return JSON.parse(fs.readFileSync(BOTS_FILE, 'utf8'));
    } catch { return []; }
}

function writeBots(bots) {
    fs.writeFileSync(BOTS_FILE, JSON.stringify(bots, null, 2));
}

function readMessages() {
    try {
        return JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8'));
    } catch { return []; }
}

function writeMessages(messages) {
    fs.writeFileSync(MESSAGES_FILE, JSON.stringify(messages, null, 2));
}

// Global değişkenler
let globalMessages = [];
let bots = [];
let botIntervals = new Map(); // botId -> interval

// Telegram mesaj gönderme
async function sendTelegramMessage(token, chatId, text) {
    try {
        const response = await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
            chat_id: chatId,
            text: text,
            parse_mode: 'HTML'
        });
        return { success: true, data: response.data };
    } catch (error) {
        return { success: false, error: error.response?.data?.description || error.message };
    }
}

// Bot gönderme işlemi (sonsuz döngü)
async function processBot(botId) {
    const bot = bots.find(b => b.id === botId);
    if (!bot || !bot.isRunning) return;
    
    if (globalMessages.length === 0) {
        console.log(`[${bot.name}] Mesaj yok, durduruluyor`);
        stopBot(botId);
        return;
    }
    
    if (bot.currentIndex >= globalMessages.length) bot.currentIndex = 0;
    const currentMsg = globalMessages[bot.currentIndex];
    if (!currentMsg) return;
    
    console.log(`[${bot.name}] Gönderiliyor: ${currentMsg.text.substring(0, 50)}...`);
    
    const result = await sendTelegramMessage(bot.token, bot.chatId, currentMsg.text);
    
    if (result.success) {
        bot.currentIndex++;
        if (bot.currentIndex >= globalMessages.length) bot.currentIndex = 0;
        bot.lastSent = new Date().toISOString();
        bot.lastMessage = currentMsg.text.substring(0, 100);
        bot.status = 'running';
        console.log(`[${bot.name}] ✓ Gönderildi (sıra: ${bot.currentIndex}/${globalMessages.length})`);
    } else {
        console.log(`[${bot.name}] ✗ HATA: ${result.error}`);
        bot.status = `error: ${result.error}`;
        bot.isRunning = false;
        stopBot(botId);
    }
    
    writeBots(bots);
}

function startBot(botId) {
    const bot = bots.find(b => b.id === botId);
    if (!bot) return false;
    if (globalMessages.length === 0) return false;
    
    if (botIntervals.has(botId)) {
        clearInterval(botIntervals.get(botId));
        botIntervals.delete(botId);
    }
    
    bot.isRunning = true;
    bot.status = 'running';
    const interval = setInterval(() => processBot(botId), bot.speedMs);
    botIntervals.set(botId, interval);
    writeBots(bots);
    return true;
}

function stopBot(botId) {
    if (botIntervals.has(botId)) {
        clearInterval(botIntervals.get(botId));
        botIntervals.delete(botId);
    }
    const bot = bots.find(b => b.id === botId);
    if (bot) {
        bot.isRunning = false;
        bot.status = 'stopped';
        writeBots(bots);
    }
}

function stopAllBots() {
    for (const [botId, interval] of botIntervals) {
        clearInterval(interval);
    }
    botIntervals.clear();
    bots.forEach(b => { b.isRunning = false; b.status = 'stopped'; });
    writeBots(bots);
}

// API Routes
app.get('/api/bots', (req, res) => {
    res.json(bots.map(b => ({ ...b, intervalId: undefined })));
});

app.post('/api/bots', (req, res) => {
    const { name, token, chatId, speedMs } = req.body;
    const newBot = {
        id: Date.now(),
        name: name || 'Bot',
        token: token,
        chatId: chatId,
        speedMs: speedMs || 2000,
        isRunning: false,
        currentIndex: 0,
        status: 'stopped',
        createdAt: new Date().toISOString()
    };
    bots.push(newBot);
    writeBots(bots);
    res.json(newBot);
});

app.delete('/api/bots/:id', (req, res) => {
    const id = parseInt(req.params.id);
    stopBot(id);
    bots = bots.filter(b => b.id !== id);
    writeBots(bots);
    res.json({ success: true });
});

app.post('/api/bots/:id/start', (req, res) => {
    const id = parseInt(req.params.id);
    const result = startBot(id);
    res.json({ success: result });
});

app.post('/api/bots/:id/stop', (req, res) => {
    const id = parseInt(req.params.id);
    stopBot(id);
    res.json({ success: true });
});

app.put('/api/bots/:id/speed', (req, res) => {
    const id = parseInt(req.params.id);
    const { speedMs } = req.body;
    const bot = bots.find(b => b.id === id);
    if (bot) {
        bot.speedMs = speedMs;
        if (bot.isRunning) {
            startBot(id); // restart
        }
        writeBots(bots);
    }
    res.json({ success: true });
});

app.get('/api/messages', (req, res) => {
    res.json(globalMessages);
});

app.post('/api/messages', (req, res) => {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'Mesaj gerekli' });
    // Emoji temizleme
    const cleanText = text.replace(/[\u{1F600}-\u{1F6FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]|[\u{1F900}-\u{1F9FF}]|[\u{1F300}-\u{1F5FF}]|[\u{1F680}-\u{1F6FF}]/gu, '').trim();
    if (!cleanText) return res.status(400).json({ error: 'Geçerli mesaj girin (emoji yasak)' });
    
    const newMsg = { id: Date.now(), text: cleanText, createdAt: new Date().toISOString() };
    globalMessages.push(newMsg);
    writeMessages(globalMessages);
    res.json(newMsg);
});

app.delete('/api/messages/:id', (req, res) => {
    const id = parseInt(req.params.id);
    globalMessages = globalMessages.filter(m => m.id !== id);
    writeMessages(globalMessages);
    res.json({ success: true });
});

app.delete('/api/messages', (req, res) => {
    globalMessages = [];
    writeMessages(globalMessages);
    res.json({ success: true });
});

// Sunucuyu başlat
function init() {
    globalMessages = readMessages();
    bots = readBots();
    
    // Örnek mesaj yoksa ekle
    if (globalMessages.length === 0) {
        globalMessages = [
            { id: Date.now(), text: "🚀 Bot aktif! Bu mesaj otomatik gönderiliyor." },
            { id: Date.now() + 1, text: "Sonsuz döngü ile çalışıyor." }
        ];
        writeMessages(globalMessages);
    }
    
    console.log(`📨 ${globalMessages.length} mesaj yüklendi`);
    console.log(`🤖 ${bots.length} bot yüklendi`);
    
    // Daha önce çalışan botları yeniden başlat
    bots.forEach(bot => {
        if (bot.isRunning) {
            setTimeout(() => startBot(bot.id), 1000);
        }
    });
}

init();

app.listen(PORT, () => {
    console.log(`🚀 Server http://localhost:${PORT} adresinde çalışıyor`);
});