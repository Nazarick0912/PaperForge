import { GoogleGenAI } from "@google/genai";
import {
  GEMINI_API_VERSION,
  OFFICIAL_GEMINI_API_BASE_URL,
} from "../documents/vision/gemini-provider.js";

export function createGeminiDeveloperClient(
  apiKey: string,
  baseUrl: string = OFFICIAL_GEMINI_API_BASE_URL,
) {
  return new GoogleGenAI({
    vertexai: false,
    apiKey,
    apiVersion: GEMINI_API_VERSION,
    httpOptions: { baseUrl },
  });
}
