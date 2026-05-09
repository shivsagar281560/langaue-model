const { GoogleGenerativeAI } = require('@google/generative-ai');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

const analyzeSentiment = async (text) => {
  const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  if (provider !== 'gemini') {
    return { riskLevel: 'low', actionRequired: false, reason: 'Sentiment analysis disabled for non-Gemini provider' };
  }

  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });

    const prompt = `
      Analyze the following user message for suicide risk, self-harm, or severe distress.
      Message: "${text}"
      
      Return a JSON object ONLY with the following structure:
      {
        "riskLevel": "low" | "medium" | "high",
        "actionRequired": boolean,
        "reason": "brief explanation",
        "mood": "Happy" | "Sad" | "Anxious" | "Calm" | "Angry" | "Neutral",
        "stressLevel": number (1-10)
      }
      Do not include markdown formatting or backticks. Just the raw JSON string.
    `;

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const textResponse = response.text();

    // Clean up potential markdown formatting
    const jsonString = textResponse.replace(/```json/g, '').replace(/```/g, '').trim();

    return JSON.parse(jsonString);
  } catch (error) {
    const message = error?.message || String(error);
    if (/api key expired|api_key_invalid|api key/i.test(message)) {
      console.warn('Sentiment Analysis Warning:', message);
    } else {
      console.error('Sentiment Analysis Error:', message);
    }
    // Fallback to safe default
    return { riskLevel: 'low', actionRequired: false, reason: 'Error in analysis' };
  }
};

module.exports = analyzeSentiment;
