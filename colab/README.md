# Colab GPU lane (shadow path)

هذا المجلد يحتوي مسار التصيير على Google Colab. **لا يغيّر أي شيء في مسار GitHub Actions**:
`render/render.mjs` و`.github/workflows/render.yml` يبقيان كما هما، وكولاب يستخدم `render/render_colab.mjs` فقط.

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/ALWAQAD-afk/cosmic-visual-pipeline/blob/main/colab/render_colab.ipynb)

## التشغيل من الهاتف
1. افتح الدفتر بالزر أعلاه.
2. `Runtime ▸ Change runtime type ▸ T4 GPU` (أو A100 إن مُنح).
3. (مرة واحدة) 🔑 `Secrets` ← أضف `GITHUB_TOKEN` بصلاحية `Contents: Read and write` على المستودع.
4. `Runtime ▸ Run all`.

## ماذا يضمن
- **بوابة GPU**: تفحص خلفيات العتاد تلقائيًا (`chromium-vulkan` ثم `chromium-egl` ثم `chromium-gl-egl` ثم `shell-egl`) وترفض المصيّر البرمجي (`swiftshader/llvmpipe/...`) أو الجلسة بلا كارت.
- **بوابة سرعة**: `MAX_SEC_PER_FRAME` يوقف التصيير إن كان أبطأ من الحد.
- **استئناف**: التصيير على دفعات `CHUNK_FRAMES` داخل نفس الجلسة الحية مع التحقق من تطابق المشهد والدقة والـFPS.
- **نشر**: Release بوسم `colab-{FPS}fps-{UTC timestamp}` مع إحصاءات GPU في الوصف (يُنفَّذ قبل نسخ Drive حتى لا يوقفه طلب الموافقة اليدوي).

## الملفات
| الملف | ملاحظة |
|---|---|
| `render_colab.ipynb` | الدفتر الحالي (المرجعي) |
| `render_gpu.ipynb` | نسخة v1 القديمة، تُركت كما هي ولم تعد مستخدمة |

## أعلام `render/render_colab.mjs`
| العلم | المعنى |
|---|---|
| `--frames N` | عدد الإطارات المطلوب تصييرها |
| `--start-frame N` | أول إطار (للدفعات/الاستئناف) — يتقدم على حساب `--shard` |
| `--gpu MODE` | اختيار خلفية WebGL (`auto-gpu`, `vulkan`, `egl`, `gl-egl`, `swiftshader`, `auto`) |
| `--require-gpu` | يفشل (exit 3) إن كان المصيّر برمجيًا |
| `--max-sec-per-frame F` | يفشل (exit 2) عند تجاوز `F` ثانية/إطار |
| `--stats-json PATH` | يكتب إحصاءات قابلة للقراءة (تُكتب حتى عند الفشل) |

`--shard/--shards/--gpu swiftshader` تبقى مدعومة تمامًا كما في `render.mjs`.
