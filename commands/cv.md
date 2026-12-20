---
description: Delegate a computer-vision task (detection, OCR, tracking, face recognition) to the computer-vision-engineer agent
---
Delegate this computer-vision task to the computer-vision-engineer agent.

- For one concrete task: call send_infantry with type "computer-vision-engineer" and access "write", giving it the full task below plus the files/folders it owns.
- If the task spans many files or needs planning and checking: call send_cavalry with type "computer-vision-engineer" instead.
- If the task is only a question about the project (no code changes), use access "read" instead.

Task: $ARGUMENTS
