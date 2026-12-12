export interface ProviderChatMessage {
    role: string;
    content: string;
}

export interface ProviderChatRequest {
    systemInstruction: string;
    history: ProviderChatMessage[];
    prompt: string;
    apiKey: string;
    modelId?: string;        // single target model (BYOK: the user's chosen model)
    modelCandidates?: string[]; // ordered failover list (curated/app-key path only)
    baseUrl?: string;        // BYOK-only: custom OpenAI-compatible endpoint
    imageDatas?: string[];
    imageMimeTypes?: string[]; // parallel to imageDatas — real per-attachment mime type; falls back to 'image/jpeg' when absent
    audioData?: string;
}

export interface GroundingCitation {
    uri: string;
    title?: string;
}

export interface ProviderChatResponse {
    content: string;
    modelUsed: string;
    success: boolean;
    error?: string;
    // Only ever populated by GeminiProvider, when google_search_retrieval
    // grounded the answer — the tool was already being paid for on every
    // Gemini request, but its citation output was previously discarded.
    groundingCitations?: GroundingCitation[];
    // Populated only by OpenRouterProvider when the model it picked returned
    // an image (choices[0].message.images[].image_url.url, a data: URL) —
    // image-capable OpenRouter models (the gemini-nano-banana family,
    // gpt-5.4-image-2, etc) return generated/edited images this way, not
    // through a separate endpoint.
    generatedImageBase64?: string;
    generatedImageMimeType?: string;
}

export interface AiProvider {
    id: string;
    chat(req: ProviderChatRequest): Promise<ProviderChatResponse>;
}
