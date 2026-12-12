import axios from 'axios';
import logger from '../../utils/logger';
import { AiProvider, ProviderChatRequest, ProviderChatResponse } from './types';

const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 15000;

const normalizeOpenRouterModel = (modelId: string): string => {
    if (!modelId) return 'meta-llama/llama-3.3-70b-instruct:free';
    const lower = modelId.toLowerCase();
    if (lower.includes('llama-3-8b-instruct')) return 'meta-llama/llama-3.1-8b-instruct:free';
    return modelId;
};

/**
 * App-key path only (curated models) — BYOK never uses OpenRouter as a provider type.
 *
 * Live-search parity with Gemini's always-on google_search_retrieval: every
 * request carries OpenRouter's web plugin (`plugins:[{id:"web"}]`, the
 * current non-deprecated replacement for the old `:online` model-slug
 * suffix) so whichever model ends up answering can ground its reply in
 * fresh results rather than only its training data.
 */
export const OpenRouterProvider: AiProvider = {
    id: 'openrouter',
    chat: async (req: ProviderChatRequest): Promise<ProviderChatResponse> => {
        const rawCandidates = req.modelCandidates && req.modelCandidates.length > 0
            ? req.modelCandidates
            : (req.modelId ? [req.modelId] : []);

        const candidates = rawCandidates.map(normalizeOpenRouterModel);
        let lastError = '';

        // Same content-array format OpenAiCompatibleProvider already sends
        // (standard OpenAI-compatible vision shape) — OpenRouter is an
        // OpenAI-compatible aggregator, so image-capable models (the
        // gemini-nano-banana family, gpt-5.4-image-2, etc, confirmed via
        // OpenRouter's own /api/v1/models to accept image input) read it
        // identically.
        const userContent: any = req.imageDatas?.length
            ? [
                { type: 'text', text: req.prompt },
                ...req.imageDatas.map((data, i) => ({
                    type: 'image_url',
                    image_url: { url: `data:${req.imageMimeTypes?.[i] || 'image/jpeg'};base64,${data}` }
                }))
            ]
            : req.prompt;

        for (const modelId of candidates) {
            try {
                const response = await axios.post(OPENROUTER_API_URL, {
                    model: modelId,
                    messages: [
                        { role: 'system', content: req.systemInstruction },
                        ...req.history.map((m) => ({ role: m.role, content: m.content })),
                        { role: 'user', content: userContent }
                    ],
                    plugins: [{ id: 'web', max_results: 5 }]
                }, {
                    headers: {
                        'Authorization': `Bearer ${req.apiKey}`,
                        'HTTP-Referer': 'https://mistreal-assistant.com',
                        'X-Title': 'Mistreal Assistant'
                    },
                    timeout: REQUEST_TIMEOUT_MS,
                    validateStatus: (status) => status < 500
                });

                const message = response.data?.choices?.[0]?.message;
                // Image-capable models (gemini-nano-banana family, etc) return
                // generated/edited images inline on the message as
                // images[].image_url.url (a data: URL) -- not through a
                // separate endpoint, and can return this with little/no text
                // content, so a present image counts as success on its own.
                const firstImageDataUrl: string | undefined = message?.images?.[0]?.image_url?.url;

                if (response.status === 200 && (message?.content || firstImageDataUrl)) {
                    let generatedImageBase64: string | undefined;
                    let generatedImageMimeType: string | undefined;
                    if (firstImageDataUrl) {
                        const match = firstImageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
                        if (match) {
                            generatedImageMimeType = match[1];
                            generatedImageBase64 = match[2];
                        }
                    }
                    return {
                        content: message.content || '',
                        modelUsed: `openrouter/${modelId}`,
                        success: true,
                        generatedImageBase64,
                        generatedImageMimeType
                    };
                }

                lastError = response.data?.error?.message || `HTTP ${response.status}`;
                logger.warn(`⚠️ OpenRouter Model ${modelId} failed: ${lastError}`);
            } catch (error: any) {
                lastError = error.message;
                logger.error(`❌ OpenRouter Connection Error [${modelId}]: ${lastError}`);
            }
        }

        return {
            content: '',
            modelUsed: '',
            success: false,
            error: `Model currently unavailable: ${lastError}. Please select another active model from the AI menu.`
        };
    }
};
