import { Router } from "express";
import { synthesize } from "../services/elevenlabs.js";
import { getOrCreate } from "../services/ttsCache.js";

const router = Router();
const MODEL = "eleven_flash_v2_5";
const FORMAT = "mp3_44100_128";      

router.post("/", async (req, res) => {
  const { text, voiceId = process.env.DEFAULT_VOICE_ID } = req.body;
  if (!text || text.length > 2000) return res.status(400).json({ error: "bad request" });

    try {
      const { audio, cached } = await getOrCreate(
        { text, voiceId, modelId: MODEL, format: FORMAT },
        () => synthesize(text, voiceId, MODEL)
    );
    res.set({ "Content-Type": "audio/mpeg", "X-Cache": cached ? "HIT" : "MISS" }).send(audio);
  } catch (err) {
    console.error("TTS error:", err.message);
    res.status(502).json({ error: "tts failed" });
  }
});
//   try {
//     const audio = await synthesize(text, voiceId);
//     res.set("Content-Type", "audio/mpeg").send(audio);
//   } catch (err) {
//     res.status(502).json({ error: "tts failed" });
//   }
// });

export default router;