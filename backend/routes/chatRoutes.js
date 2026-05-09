const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const analyzeSentiment = require('../services/sentimentAnalysis');
const sendEmail = require('../services/emailService');
const User = require('../models/User');
const MoodLog = require('../models/MoodLog');
const ChatLog = require('../models/ChatLog');
const { generateChatResponse } = require('../services/llmService');

// @desc    Get chat history
// @route   GET /api/chat
// @access  Private
router.get('/', protect, async (req, res) => {
    try {
        const { sessionId } = req.query;
        const query = { user: req.user.id };
        if (sessionId) {
            query.sessionId = sessionId;
        }

        const history = await ChatLog.find(query).sort({ createdAt: 1 });
        // Transform for frontend
        const formattedHistory = history.map(log => ({
            role: log.role,
            text: log.message,
        }));
        res.json(formattedHistory);
    } catch (error) {
        console.error('Error fetching chat history:', error);
        res.status(500).json({ message: 'Server Error' });
    }
});

// @desc    Send a message to the AI
// @route   POST /api/chat
// @access  Private
router.post('/', protect, async (req, res) => {
    const { message, sessionId } = req.body;

    if (!message) {
        return res.status(400).json({ message: 'Message is required' });
    }

    try {
        // 0. Save User Message
        await ChatLog.create({
            user: req.user.id,
            role: 'user',
            message: message,
            sessionId: sessionId || 'default-session',
        });

        // 1. Analyze Sentiment
        const sentiment = await analyzeSentiment(message);
        console.log('Sentiment Analysis Result:', sentiment);

        // 2. Check for Crisis
        if (sentiment.riskLevel === 'high' && sentiment.actionRequired) {
            const user = await User.findById(req.user.id);
            if (user.emergencyContact) {
                await sendEmail({
                    to: user.emergencyContact,
                    subject: 'URGENT: Mental Health Alert',
                    text: `Your contact ${user.name} has expressed severe distress.Message: "${message}".Please check on them immediately.`,
                    html: `< p > Your contact < strong > ${user.name}</strong > has expressed severe distress.</p ><p>Message: "${message}"</p><p>Please check on them immediately.</p>`,
                });
                console.log('Emergency email sent to:', user.emergencyContact);
            }
        }

        // 3. Auto-Log Mood
        if (sentiment.mood && sentiment.stressLevel) {
            try {
                await MoodLog.create({
                    user: req.user.id,
                    mood: sentiment.mood,
                    stressLevel: sentiment.stressLevel,
                    note: 'Auto-detected from chat'
                });
                console.log('Mood auto-logged:', sentiment.mood, sentiment.stressLevel);
            } catch (err) {
                console.error('Error auto-logging mood:', err);
            }
        }

        // 4. Generate AI Response
        // Fetch recent history for context (last 10 messages of THIS session)
        const historyQuery = { user: req.user.id };
        if (sessionId) historyQuery.sessionId = sessionId;

        const recentHistory = await ChatLog.find(historyQuery)
            .sort({ createdAt: -1 })
            .limit(10);

        // Convert to Gemini format (reverse because we fetched newest first)
        const historyForAi = recentHistory.reverse().map(log => ({
            role: log.role,
            parts: [{ text: log.message }],
        }));

        // Add system instruction as the first history item if possible, or just rely on the prompt
        // Gemini API `startChat` history expects user/model turns.
        // We can prepend a system message if we want, or just rely on the model's training.
        // For simplicity, let's just use the history we have, but ensure it starts with user if needed?
        // Actually, let's just start a fresh chat with the history we have.

        let text;
        let warning;

        try {
            const result = await generateChatResponse({ message, historyForAi });
            text = result.text;
        } catch (aiError) {
            const aiMessage = aiError?.message || String(aiError);
            console.error('LLM Chat Error:', aiMessage);

            if (aiError?.status === 429) {
                warning = 'Z.ai is temporarily overloaded (429). Try again in a few seconds.';
                text = "I'm having trouble responding right now because the service is busy. Please try again in a few seconds.";
            } else if (/ZAI_API_KEY is not set/i.test(aiMessage)) {
                warning = 'ZAI_API_KEY is not set. Add it in backend/.env and set LLM_PROVIDER=zai.';
            } else if (/api key expired|api_key_invalid|api key/i.test(aiMessage)) {
                warning = 'LLM API key is missing/expired/invalid. If using Gemini, update GEMINI_API_KEY in backend/.env.';
            } else if (/ollama/i.test(aiMessage) || /localhost:11434/i.test(aiMessage)) {
                warning = 'Ollama is not reachable. Start Ollama and set LLM_PROVIDER=ollama (and optionally OLLAMA_MODEL) in backend/.env.';
            } else {
                warning = 'AI service is temporarily unavailable.';
            }

            if (!text) {
                text = "I'm here with you. Can you tell me a little more about what's on your mind right now?";
            }
        }

        // 5. Save AI Response
        await ChatLog.create({
            user: req.user.id,
            role: 'model',
            message: text,
            sessionId: sessionId || 'default-session',
        });

        res.json({
            response: text,
            sentiment: sentiment,
            ...(warning ? { warning } : {}),
        });

    } catch (error) {
        console.error('Chat Error:', error);
        res.status(500).json({ message: 'Server Error' });
    }
});

// @desc    Clear chat history
// @route   DELETE /api/chat
// @access  Private
router.delete('/', protect, async (req, res) => {
    try {
        await ChatLog.deleteMany({ user: req.user.id });
        res.json({ message: 'Chat history cleared' });
    } catch (error) {
        console.error('Error clearing chat history:', error);
        res.status(500).json({ message: 'Server Error' });
    }
});

module.exports = router;
