/**
 * Image-provider registry — one place for every provider `studio image` can plan:
 * host allowlists, key variables, model variables and per-run budget caps.
 *
 * fal is the only LIVE adapter today. gemini / huggingface / ideogram / recraft
 * are RESERVED SLOTS: `studio image` prints their dry-run plan (endpoint +
 * payload + masked key) and refuses --live until the adapter is implemented
 * together with a key. The registry itself never sends anything.
 */
import { buildPlan, maskKey, type FalKind, type FalPlan } from './fal.ts';

export type ImageKind = FalKind;

export interface ProviderSpec {
  id: string;
  label: string;
  hosts: string[];                      // request allowlist (hosts the adapter may ever call)
  keyVar: string;                       // env var holding the key (design/.env)
  budgetVar: string;                    // env var capping images per run
  live: boolean;                        // live adapter implemented?
  kinds: ImageKind[];                   // kinds this provider can plan
  defaults: Record<string, string>;     // kind → default model id (overridable per env)
  note: string;
}

export const DEFAULT_MAX_PER_RUN = 20;

export const PROVIDER_SPECS: ProviderSpec[] = [
  {
    id: 'fal', label: 'fal.ai',
    hosts: ['queue.fal.run', 'fal.run', 'rest.alpha.fal.ai', 'rest.fal.ai'],
    keyVar: 'FAL_KEY', budgetVar: 'FAL_MAX_IMAGES_PER_RUN', live: true,
    kinds: ['generate', 'remove-bg', 'upscale'],
    defaults: {
      generate: 'fal-ai/flux-pro/v1.1-ultra',
      'remove-bg': 'fal-ai/birefnet',
      upscale: 'fal-ai/esrgan',
    },
    note: 'queue REST · dry-run + live implemented; live waits for FAL_KEY',
  },
  {
    id: 'gemini', label: 'Google AI Studio (Gemini)',
    hosts: ['generativelanguage.googleapis.com'],
    keyVar: 'GEMINI_API_KEY', budgetVar: 'GEMINI_MAX_IMAGES_PER_RUN', live: false,
    kinds: ['generate'],
    defaults: { generate: 'gemini-2.5-flash-image' },
    note: 'generate-only slot; background removal stays with fal BiRefNet',
  },
  {
    id: 'huggingface', label: 'Hugging Face (Inference Providers)',
    hosts: ['router.huggingface.co', 'api-inference.huggingface.co'],
    keyVar: 'HF_TOKEN', budgetVar: 'HF_MAX_IMAGES_PER_RUN', live: false,
    kinds: ['generate', 'remove-bg', 'upscale'],
    defaults: {
      generate: 'black-forest-labs/FLUX.1-schnell',
      'remove-bg': 'briaai/RMBG-1.4',
      upscale: 'caidas/swin2SR-realworld-sr-x4-64-bsrgan-psnr',
    },
    note: 'one router endpoint per model id; verify model availability when going live',
  },
  {
    id: 'ideogram', label: 'Ideogram',
    hosts: ['api.ideogram.ai'],
    keyVar: 'IDEOGRAM_API_KEY', budgetVar: 'IDEOGRAM_MAX_IMAGES_PER_RUN', live: false,
    kinds: ['generate'],
    defaults: { generate: 'ideogram-v3' },
    note: 'typography-strong generation; generate-only slot',
  },
  {
    id: 'recraft', label: 'Recraft',
    hosts: ['external.api.recraft.ai', 'api.recraft.ai'],
    keyVar: 'RECRAFT_API_KEY', budgetVar: 'RECRAFT_MAX_IMAGES_PER_RUN', live: false,
    kinds: ['generate'],
    defaults: { generate: 'recraftv3' },
    note: 'vector / brand-style generation; generate-only slot',
  },
];

export interface ProviderState {
  spec: ProviderSpec;
  key: string | null;
  maxPerRun: number;
  models: Record<string, string>;
}

export interface ImageEnv {
  defaultProvider: string;                       // design/.env → IMAGE_PROVIDER
  providers: Record<string, ProviderState>;
}

function modelVar(id: string, kind: ImageKind): string {
  return `${id.toUpperCase()}_MODEL_${kind.toUpperCase().replace(/-/g, '_')}`;
}

export function loadImageEnv(root: string): ImageEnv {
  try {
    // Node >= 20.12 loads KEY=VALUE pairs into process.env. Missing file = fine.
    process.loadEnvFile(`${root}/.env`);
  } catch { /* no .env yet — dry-run works without one */ }
  const providers: Record<string, ProviderState> = {};
  for (const spec of PROVIDER_SPECS) {
    const key = (process.env[spec.keyVar] || '').trim();
    const maxRaw = Number(process.env[spec.budgetVar] || '');
    const models: Record<string, string> = {};
    for (const kind of spec.kinds) {
      models[kind] = (process.env[modelVar(spec.id, kind)] || spec.defaults[kind] || '').trim();
    }
    providers[spec.id] = {
      spec,
      key: key.length > 0 ? key : null,
      maxPerRun: Number.isFinite(maxRaw) && maxRaw >= 1 ? Math.floor(maxRaw) : DEFAULT_MAX_PER_RUN,
      models,
    };
  }
  return {
    defaultProvider: (process.env.IMAGE_PROVIDER || 'fal').trim().toLowerCase(),
    providers,
  };
}

export interface SlotPlan {
  provider: string;
  kind: ImageKind;
  model: string | null;
  url: string;
  authHeader: string;                            // 'Key' | 'Bearer' | 'x-goog-api-key' | 'Api-Key'
  payload: Record<string, unknown> | null;
  reserved: string | null;                       // set → dry-run only for this kind
  note: string;
}

export interface SlotInput {
  prompt?: string;
  inputPath?: string;
  inputBytes?: number;
  scale?: number;
}

export function buildSlotPlan(state: ProviderState, kind: ImageKind, input: SlotInput): SlotPlan {
  const { spec } = state;
  if (!spec.kinds.includes(kind)) {
    return {
      provider: spec.id, kind, model: null, url: '', authHeader: '', payload: null,
      reserved: `${spec.label} slot plans ${spec.kinds.join(' / ')} only — use fal for ${kind} (BiRefNet / ESRGAN)`,
      note: spec.note,
    };
  }
  const model = state.models[kind];
  if (spec.id === 'fal') {
    const plan: FalPlan = buildPlan(kind, state.models, input);
    return { provider: 'fal', kind, model: plan.model, url: plan.url, authHeader: 'Key',
      payload: plan.payload, reserved: null, note: plan.note };
  }
  const ph = `<data URI of ${input.inputPath ?? 'the input'} (${input.inputBytes ?? '?'} bytes)>`;
  if (spec.id === 'gemini') {
    return {
      provider: 'gemini', kind, model,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      authHeader: 'x-goog-api-key',
      payload: {
        contents: [{ parts: [{ text: input.prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'] },
      },
      reserved: null,
      note: `${spec.note} · model id editable via ${modelVar('gemini', kind)}`,
    };
  }
  if (spec.id === 'huggingface') {
    const payload = kind === 'generate' ? { inputs: input.prompt }
      : { inputs: ph, parameters: kind === 'upscale' ? { scale: input.scale ?? 2 } : {} };
    return {
      provider: 'huggingface', kind, model,
      url: `https://router.huggingface.co/hf-inference/models/${model}`,
      authHeader: 'Bearer',
      payload,
      reserved: null,
      note: `${spec.note} · model id editable via ${modelVar('huggingface', kind)}`,
    };
  }
  if (spec.id === 'ideogram') {
    return {
      provider: 'ideogram', kind, model,
      url: 'https://api.ideogram.ai/generate',
      authHeader: 'Api-Key',
      payload: { image_request: { prompt: input.prompt, aspect_ratio: 'ASPECT_3_4', model } },
      reserved: null,
      note: `${spec.note} · model id editable via ${modelVar('ideogram', kind)}`,
    };
  }
  // recraft
  return {
    provider: 'recraft', kind, model,
    url: 'https://external.api.recraft.ai/v1/images/generations',
    authHeader: 'Bearer',
    payload: { prompt: input.prompt, model, size: '1024x1536' },
    reserved: null,
    note: `${spec.note} · model id editable via ${modelVar('recraft', kind)}`,
  };
}

export { maskKey };
