import {
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys';
import pino from 'pino';
import express from 'express';
import { handleMessage, sendAutoZikr } from './handler.js';
import chalk from 'chalk';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

// === إعدادات الرقم ===
const PHONE_NUMBER = '967781818508';
const OWNER_JID = PHONE_NUMBER + '@s.whatsapp.net';

// === تسجيل وقت التشغيل ===
export const startTime = Date.now();

// === إعداد خادم Express لضمان بقاء الخدمة نشطة ===
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
    res.status(200).json({ status: 'Hancock Bot is running', target_number: PHONE_NUMBER, uptime: Date.now() - startTime });
});

app.listen(PORT, () => {
    console.log(chalk.green(`✅ Server is running on port ${PORT}`));
});

const cities = [
    { name: 'مكة المكرمة', city: 'Makkah', country: 'Saudi Arabia' },
    { name: 'الرباط', city: 'Rabat', country: 'Morocco' },
    { name: 'أبو ظبي', city: 'Abu Dhabi', country: 'United Arab Emirates' },
    { name: 'القاهرة', city: 'Cairo', country: 'Egypt' }
];

async function getPrayerTimes(city, country) {
    try {
        const response = await axios.get(`https://api.aladhan.com/v1/timingsByCity?city=${city}&country=${country}&method=4`);
        return response.data.data.timings;
    } catch (error) {
        console.error(`Error fetching prayer times for ${city}:`, error);
        return null;
    }
}

async function checkAndSendPrayerNotifications(sock) {
    const now = new Date();
    const currentTime = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    
    const STATS_DB = './data/stats.json';
    let stats = { users: {} };
    if (fs.existsSync(STATS_DB)) {
        stats = JSON.parse(fs.readFileSync(STATS_DB, 'utf-8'));
    }
    const groups = Object.keys(stats.users).filter(jid => jid.endsWith('@g.us'));

    for (const cityInfo of cities) {
        const timings = await getPrayerTimes(cityInfo.city, cityInfo.country);
        if (!timings) continue;

        const prayerNames = {
            'Fajr': 'الفجر',
            'Dhuhr': 'الظهر',
            'Asr': 'العصر',
            'Maghrib': 'المغرب',
            'Isha': 'العشاء'
        };

        for (const [key, time] of Object.entries(timings)) {
            if (prayerNames[key] && time === currentTime) {
                const message = `*🕌 حان الآن موعد أذان ${prayerNames[key]} بتوقيت ${cityInfo.name} 🕌*\n\n*﴿إِنَّ الصَّلَاةَ كَانَتْ عَلَى الْمُؤْمِنِينَ كِتَابًا مَوْقُوتًا﴾*\n\n*『𝑯𝒂𝒏𝒄𝒐𝒄𝒌⊰❄️⊱𝒃𝒐𝒕』*`;
                for (const groupJid of groups) {
                    try {
                        await sock.sendMessage(groupJid, { text: message });
                    } catch (e) {}
                }
            }
        }
    }
}

async function connectToWhatsApp() {
    console.log(chalk.cyan.bold('\n🧊 HANCOCK BOT - STARTING FOR ' + PHONE_NUMBER + ' 🧊\n'));
    
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Ubuntu', 'Chrome', '20.0.04'], 
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
        },
        shouldIgnoreJid: (jid) => /status@broadcast/.test(jid),
        connectTimeoutMs: 60000,
        keepAliveIntervalMs: 15000,
        retryRequestDelayMs: 5000,
    });

    if (!sock.authState.creds.registered) {
        console.log(chalk.yellow(`⏳ Waiting 10 seconds before requesting pairing code for: ${PHONE_NUMBER}...`));
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(PHONE_NUMBER);
                console.log(chalk.white.bgGreen.bold('\n\n========================================='));
                console.log(chalk.white.bgGreen.bold('      YOUR WHATSAPP PAIRING CODE:       '));
                console.log(chalk.black.bgWhite.bold(`             ${code}             `));
                console.log(chalk.white.bgGreen.bold('=========================================\n\n'));
            } catch (err) {
                console.error(chalk.red('❌ Failed to request pairing code:'), err);
            }
        }, 10000);
    }

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'connecting') console.log(chalk.blue('⏳ Connecting to WhatsApp...'));
        if (connection === 'open') {
            console.log(chalk.green.bold('\n✅ SUCCESS: Connected to ' + PHONE_NUMBER + '\n'));
            setTimeout(async () => {
                try {
                    await sock.sendMessage(OWNER_JID, { 
                        text: `*🧊 تم ربط هانكوك بوت بنجاح! 🧊*\n\nمرحباً بك يا صاحب الرقم ${PHONE_NUMBER}\nتم تفعيل نظام الأذكار ومواقيت الصلاة.` 
                    });
                } catch (err) {}
            }, 3000);
        }
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect?.error)?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) setTimeout(() => connectToWhatsApp(), 5000);
        }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async (m) => {
        try {
            const message = m.messages[0];
            if (!message.message) return;
            await handleMessage(sock, message, OWNER_JID, PHONE_NUMBER);
        } catch (error) {
            console.error('Error handling message:', error);
        }
    });

    // نظام الأذكار التلقائي (كل ساعة)
    setInterval(async () => {
        console.log(chalk.blue('🕌 Sending auto zikr to groups...'));
        try {
            await sendAutoZikr(sock);
        } catch (e) {
            console.error('❌ Error sending auto zikr:', e);
        }
    }, 60 * 60 * 1000);

    // نظام مواقيت الصلاة (كل دقيقة)
    setInterval(async () => {
        try {
            await checkAndSendPrayerNotifications(sock);
        } catch (e) {
            console.error('❌ Error in prayer notification system:', e);
        }
    }, 60 * 1000);

    return sock;
}

process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled Rejection:', err));

connectToWhatsApp().catch(err => console.error(chalk.red('Fatal Error:'), err));
