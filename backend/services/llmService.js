const DEFAULT_SYSTEM_PROMPT =
    'You are Serenity, a warm, caring, and empathetic human friend. ' +
    'Speak naturally, like a real person, with emotion and warmth. ' +
    'Keep responses VERY CONCISE and conversational (max 2-3 sentences). ' +
    'If a user expresses suicidal thoughts or severe distress, provide these Indian resources: ' +
    '1. Kiran (24/7): 1800-599-0019. 2. AASRA (24/7): +91-9820466726. 3. Vandrevala Foundation (24/7): +91-9999666555.';

const mapChatHistoryToOllamaMessages = (historyForAi) => {
    // historyForAi uses { role: 'user'|'model', parts:[{text}] }
    // Ollama expects { role: 'system'|'user'|'assistant', content }
    return (historyForAi || [])
        .map((turn) => {
            const content = turn?.parts?.[0]?.text;
            if (!content) return null;
            const role = turn.role === 'model' ? 'assistant' : 'user';
            return { role, content };
        })
        .filter(Boolean);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const fetchWithTimeout = async (url, options, timeoutMs = 25000) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
};

const generateWithOllama = async ({ message, historyForAi, systemPrompt }) => {
    const baseUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
    const model = process.env.OLLAMA_MODEL || 'llama3.1';

    const messages = [
        { role: 'system', content: systemPrompt || DEFAULT_SYSTEM_PROMPT },
        ...mapChatHistoryToOllamaMessages(historyForAi),
        { role: 'user', content: message },
    ];

    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            messages,
            stream: false,
        }),
    });

    if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new Error(`Ollama error (${res.status}): ${text || res.statusText}`);
        err.status = res.status;
        throw err;
    }

    const json = await res.json();
    const content = json?.message?.content;
    if (!content) {
        throw new Error('Ollama returned an empty response');
    }

    return { text: content };
};

const mapChatHistoryToZaiMessages = (historyForAi) => {
    // historyForAi uses Gemini-style: { role: 'user'|'model', parts:[{text}] }
    // Z.ai chat completions uses OpenAI-style: { role: 'system'|'user'|'assistant', content }
    return (historyForAi || [])
        .map((turn) => {
            const content = turn?.parts?.[0]?.text;
            if (!content) return null;
            const role = turn.role === 'model' ? 'assistant' : 'user';
            return { role, content };
        })
        .filter(Boolean);
};

const generateWithZai = async ({ message, historyForAi, systemPrompt }) => {
    const apiKey = process.env.ZAI_API_KEY;
    if (!apiKey) {
        const err = new Error('ZAI_API_KEY is not set');
        err.code = 'MISSING_ZAI_API_KEY';
        throw err;
    }

    // Per docs: https://api.z.ai/api/paas/v4/chat/completions
    const configured = process.env.ZAI_BASE_URL || 'https://api.z.ai/api/paas/v4';
    const endpoint = /\/chat\/completions\/?$/.test(configured)
        ? configured.replace(/\/$/, '')
        : `${configured.replace(/\/$/, '')}/chat/completions`;

    const model = process.env.ZAI_MODEL || 'glm-4.7-flash';

    const messages = [
        { role: 'system', content: systemPrompt || DEFAULT_SYSTEM_PROMPT },
        ...mapChatHistoryToZaiMessages(historyForAi),
        { role: 'user', content: message },
    ];

    const requestOptions = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            messages,
            stream: false,
            temperature: 0.9,
            max_tokens: 512,
        }),
    };

    const maxAttempts = Number.parseInt(process.env.ZAI_MAX_RETRIES || '2', 10) + 1;
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let res;
        try {
            res = await fetchWithTimeout(endpoint, requestOptions, 25000);
        } catch (e) {
            const isTimeout = e?.name === 'AbortError';
            const err = new Error(
                `Z.ai request failed: ${isTimeout ? 'timeout' : (e?.message || String(e))}`
            );
            err.status = isTimeout ? 503 : 0;
            lastError = err;

            if (attempt === maxAttempts) {
                throw err;
            }

            await sleep(Math.min(400 * Math.pow(2, attempt - 1), 4000));
            continue;
        }

        if (res.ok) {
            const json = await res.json();

            // Some providers return a JSON error payload even with HTTP 200.
            if (json?.error) {
                const zaiCode = json?.error?.code;
                const isOverloaded = zaiCode === '1305' || /overload/i.test(json?.error?.message || '');
                const err = new Error(
                    `Z.ai error (${zaiCode || res.status}): ${json?.error?.message || 'Unknown error'}`
                );
                // Map known overload signal to 429 so callers can show a "busy" message.
                err.status = isOverloaded ? 429 : res.status;
                err.zaiCode = zaiCode;
                throw err;
            }

            const choice0 = json?.choices?.[0];
            let content = choice0?.message?.content ?? choice0?.text;

            if (Array.isArray(content)) {
                content = content
                    .map((part) => (typeof part === 'string' ? part : part?.text))
                    .filter(Boolean)
                    .join('');
            }

            if (typeof content !== 'string' || content.trim().length === 0) {
                const err = new Error('Z.ai returned an unexpected/empty response');
                err.status = res.status;
                err.debug = {
                    hasChoices: Array.isArray(json?.choices),
                    choice0Keys: choice0 && typeof choice0 === 'object' ? Object.keys(choice0) : null,
                    topLevelKeys: json && typeof json === 'object' ? Object.keys(json) : null,
                };
                throw err;
            }

            return { text: content };
        }

        const bodyText = await res.text().catch(() => '');
        const err = new Error(`Z.ai error (${res.status}): ${bodyText || res.statusText}`);
        err.status = res.status;
        lastError = err;

        const shouldRetry = res.status === 429 || res.status >= 500;
        if (!shouldRetry || attempt === maxAttempts) {
            throw err;
        }

        const retryAfter = res.headers.get('retry-after');
        const retryAfterMs = retryAfter && !Number.isNaN(Number(retryAfter))
            ? Number(retryAfter) * 1000
            : (400 * Math.pow(2, attempt - 1));

        await sleep(Math.min(retryAfterMs, 4000));
    }

    throw lastError || new Error('Z.ai request failed');
};

const generateWithGemini = async ({ message, historyForAi }) => {
    const { GoogleGenerativeAI } = require('@google/generative-ai');

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });

    const chat = model.startChat({
        history: [
            {
                role: 'user',
                parts: [{ text: DEFAULT_SYSTEM_PROMPT }],
            },
            {
                role: 'model',
                parts: [{ text: 'I understand. I am here to listen and support you with compassion and empathy.' }],
            },
            ...(historyForAi || []),
        ],
    });

    const result = await chat.sendMessage(message);
    const response = await result.response;
    return { text: response.text() };
};

const generateChatResponse = async ({ message, historyForAi }) => {
    const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();

    if (provider === 'ollama') {
        return generateWithOllama({ message, historyForAi });
    }

    if (provider === 'zai' || provider === 'z.ai') {
        return generateWithZai({ message, historyForAi });
    }

    return generateWithGemini({ message, historyForAi });
};

module.exports = {
    generateChatResponse,
    DEFAULT_SYSTEM_PROMPT,
};
