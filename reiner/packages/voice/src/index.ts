/**
 * @file Public entry point of `@co-reiner/voice`: the voice plugin (also the default export, which
 * `/plugin add voice` loads) and the parts it is made of.
 * @see {@link ../docs/voice.md | Voice mode}
 */
import { voicePlugin } from './plugin.ts';

export { readVoiceSettings, SPEAKERS, STT_MODELS, VoiceSettings } from './config.ts';
export { createConversation } from './conversation.ts';
export { type Engine, type EngineCommand, EngineEvent, type EngineStarter } from './engine.ts';
export { callsName } from './name.ts';
export { batchMessage, SPEAK_TOOL, startMessage } from './prompts.ts';
export { startVoiceSession, type VoiceSession } from './session.ts';
export { voicePlugin };
export const plugin = voicePlugin;
export default voicePlugin;
