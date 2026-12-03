"""
Render the spoken table calls ("Check", "Raise", "Three-bet"…) for each voice, with Piper
(https://github.com/OHF-Voice/piper1-gpl) and the LibriTTS-R voice model (CC BY 4.0).
The clips are committed in apps/web/public/voices, so this only needs running to change them.

  python3 -m venv venv && ./venv/bin/pip install piper-tts
  ./venv/bin/python -m piper.download_voices --download-dir voices en_US-libritts_r-medium
  ln -s venv/lib/python3.*/site-packages/piper/espeak-ng-data espeak-ng-data   # espeak wants a short path
  ./venv/bin/python /path/to/scripts/make-voices.py /path/to/apps/web/public/voices
"""
import os, subprocess, sys, wave
import numpy as np
from piper import PiperVoice, SynthesisConfig

# LibriTTS-R speakers picked for clear recordings and a spread of pitch: five women, five men.
# (speaker id, pace: <1 is quicker)
VOICES = [
    (482, 0.95), (422, 0.92), (266, 0.95), (12, 0.92), (316, 0.95),
    (296, 0.95), (48, 0.92), (818, 0.95), (568, 0.92), (460, 0.95),
]
PHRASES = {
    'check': 'Check.', 'call': 'Call.', 'fold': 'Fold.', 'allin': 'All in!',
    'bet': 'Bet.', 'raise': 'Raise.', '3bet': 'Three-bet.', '4bet': 'Four-bet.', '5bet': 'Five-bet.',
}

out_dir = sys.argv[1]
v = PiperVoice.load('voices/en_US-libritts_r-medium.onnx', espeak_data_dir='espeak-ng-data')
sr = v.config.sample_rate

def trim(x, thresh=0.02, pad=0.03):
    idx = np.where(np.abs(x) > thresh)[0]
    if not len(idx): return x
    p = int(pad * sr)
    return x[max(0, idx[0] - p): idx[-1] + p]

for n, (sid, pace) in enumerate(VOICES):
    d = os.path.join(out_dir, f'v{n}')
    os.makedirs(d, exist_ok=True)
    for key, text in PHRASES.items():
        x = np.concatenate([c.audio_float_array for c in v.synthesize(text, SynthesisConfig(speaker_id=sid, length_scale=pace, noise_scale=0.5, noise_w_scale=0.6))])
        x = trim(x)
        x = x / max(1e-6, np.sqrt((x ** 2).mean())) * 0.12  # even loudness across voices
        x = np.clip(x, -0.98, 0.98)
        fade = int(0.01 * sr); x[:fade] *= np.linspace(0, 1, fade); x[-fade:] *= np.linspace(1, 0, fade)
        wav = os.path.join(d, f'{key}.wav')
        with wave.open(wav, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
            w.writeframes((x * 32767).astype(np.int16).tobytes())
        subprocess.run(['afconvert', '-f', 'm4af', '-d', 'aac', '-b', '48000', wav, os.path.join(d, f'{key}.m4a')], check=True)
        os.remove(wav)
    print('voice', n, 'speaker', sid)
