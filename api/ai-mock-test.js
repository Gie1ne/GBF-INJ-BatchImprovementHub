export const config = {
  maxDuration: 60,
};

const ALLOWED_ROLES = new Set(['acadhead', 'admin', 'superadmin']);
const EXAM_TYPES = new Set([
  'multiple-choice',
  'true-or-false',
  'identification',
  'enumeration',
  'problem-solving',
  'mixed',
]);

function examTypeLabel(type) {
  return {
    'multiple-choice': 'Multiple Choice',
    'true-or-false': 'True or False',
    identification: 'Identification',
    enumeration: 'Enumeration',
    'problem-solving': 'Problem Solving / Computation',
    mixed: 'Mixed Exam',
  }[type] || type;
}

function buildPrompt({ subject, topic, examType, itemCount, sourceFileName, sourceText }) {
  return `You are an expert teacher creating a Thursday mock test for Filipino technical-vocational scholars.

Create exactly ${itemCount} items.
Subject: ${subject}
Topic: ${topic}
Exam type: ${examTypeLabel(examType)}
Source file: ${sourceFileName}

Rules:
- Use ONLY facts, formulas, terms, and examples supported by the source text below. Do not invent facts outside the source.
- If the source is insufficient for a detail, ask about a supported concept instead.
- Make questions clear, fair, and suitable for a Thursday mock test.
- For multiple-choice: exactly 4 choices, only one correct answer, and "answer" must exactly match one choice.
- For true-or-false: choices must be ["True", "False"], and "answer" must be "True" or "False".
- For identification: answer should be a short term, name, symbol, value, or phrase. Include acceptableAnswers with common equivalent spellings/forms.
- For enumeration: "answer" must be an array of the expected items. The question must state how many items to enumerate.
- For problem-solving/computation: include given values from the source, require a computed answer with unit when applicable, and explain the solution step by step in "explanation". Include acceptableAnswers with equivalent numeric/unit forms.
- For mixed: mix the above types appropriately. Every question must have its own "type".
- For non-mixed exams, every question "type" must be "${examType}".
- Each question is worth 1 point unless enumeration/problem-solving clearly needs more; keep points simple.
- Explanations must briefly teach why the answer is correct, based on the source.
- Return JSON only. No markdown fences. No extra commentary.

Return this exact JSON shape:
{
  "title": "Thursday Mock Test: ${topic}",
  "topic": "${topic}",
  "questions": [
    {
      "type": "${examType === 'mixed' ? 'multiple-choice' : examType}",
      "question": "Question text",
      "choices": ["Choice A", "Choice B", "Choice C", "Choice D"],
      "answer": "Correct answer or array for enumeration",
      "acceptableAnswers": ["Equivalent answer"],
      "explanation": "Brief explanation",
      "points": 1
    }
  ]
}

For non-choice questions, use "choices": [].

SOURCE TEXT:
${sourceText}`;
}

function parseJsonText(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function callGemini(prompt) {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          maxOutputTokens: 16384,
        },
      }),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Gemini request failed (HTTP ${response.status}).`);
  }
  const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
  if (!text) throw new Error('Gemini returned an empty response. Please generate again.');
  return parseJsonText(text);
}

async function callOpenAiCompatible(prompt) {
  const apiKey = process.env.AI_API_KEY;
  const baseUrl = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.AI_MODEL;
  if (!model) {
    throw new Error('Missing AI_MODEL. Set GEMINI_API_KEY, or set AI_API_KEY + AI_MODEL in Vercel Environment Variables.');
  }
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'Return valid JSON only.' },
        { role: 'user', content: prompt },
      ],
      response_format: { type: 'json_object' },
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `AI request failed (HTTP ${response.status}).`);
  }
  const text = data?.choices?.[0]?.message?.content || '';
  if (!text) throw new Error('AI returned an empty response. Please generate again.');
  return parseJsonText(text);
}

function normalizeTest(raw, { topic, examType, itemCount }) {
  const questions = Array.isArray(raw?.questions) ? raw.questions : [];
  if (questions.length !== itemCount) {
    throw new Error(`AI returned ${questions.length} items instead of ${itemCount}. Please generate again.`);
  }

  const normalizedQuestions = questions.map((q, index) => {
    const type = EXAM_TYPES.has(q?.type) && q.type !== 'mixed'
      ? q.type
      : examType === 'mixed'
        ? 'multiple-choice'
        : examType;
    const choices = Array.isArray(q?.choices) ? q.choices.map(String).filter(Boolean) : [];
    if (!q?.question || q?.answer === undefined || q?.answer === null || q?.answer === '') {
      throw new Error(`AI item ${index + 1} is incomplete. Please generate again.`);
    }
    if (type === 'multiple-choice' && choices.length !== 4) {
      throw new Error(`AI item ${index + 1} must have exactly 4 choices. Please generate again.`);
    }
    return {
      type,
      question: String(q.question),
      choices: type === 'true-or-false' ? ['True', 'False'] : choices,
      answer: q.answer,
      acceptableAnswers: Array.isArray(q.acceptableAnswers) ? q.acceptableAnswers.map(String) : [],
      explanation: String(q.explanation || ''),
      points: Number(q.points || 1) > 0 ? Number(q.points || 1) : 1,
    };
  });

  return {
    title: String(raw?.title || `Thursday Mock Test: ${topic}`),
    topic: String(raw?.topic || topic),
    questions: normalizedQuestions,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const subject = String(payload?.subject || '').trim();
    const topic = String(payload?.topic || '').trim() || subject;
    const examType = String(payload?.examType || '').trim();
    const itemCount = Number(payload?.itemCount);
    const sourceFileName = String(payload?.sourceFileName || 'Uploaded topic').trim();
    const sourceText = String(payload?.sourceText || '').trim();
    const role = String(payload?.requestedBy?.role || '').trim();

    if (!ALLOWED_ROLES.has(role)) {
      return res.status(403).json({ error: 'Only Acad Head, Admin (Teacher), or Developer can generate AI mock tests.' });
    }
    if (!subject) return res.status(400).json({ error: 'Subject is required.' });
    if (!EXAM_TYPES.has(examType)) return res.status(400).json({ error: 'Choose a valid exam type.' });
    if (!Number.isInteger(itemCount) || itemCount < 5 || itemCount > 50) {
      return res.status(400).json({ error: 'Item count must be from 5 to 50.' });
    }
    if (sourceText.length < 300) {
      return res.status(400).json({ error: 'Not enough readable source text. Upload a text-based PDF/DOCX or run OCR first.' });
    }
    if (sourceText.length > 70000) {
      return res.status(400).json({ error: 'Source text is too long. Upload a shorter topic file.' });
    }
    if (!process.env.GEMINI_API_KEY && !process.env.AI_API_KEY) {
      return res.status(500).json({
        error: 'AI is not configured yet. Add GEMINI_API_KEY in Vercel Environment Variables, then redeploy.',
      });
    }

    const prompt = buildPrompt({ subject, topic, examType, itemCount, sourceFileName, sourceText });
    const raw = process.env.GEMINI_API_KEY
      ? await callGemini(prompt)
      : await callOpenAiCompatible(prompt);
    const test = normalizeTest(raw, { topic, examType, itemCount });

    return res.status(200).json({ ok: true, test });
  } catch (err) {
    console.error('AI Mock Test Error:', err);
    return res.status(500).json({ error: err.message || 'AI mock test generation failed.' });
  }
}
