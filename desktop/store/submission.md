# Partner Center submission

## Notes for certification

> HieriesCode is a coding agent: it reads and edits files in a folder the user picks, and runs commands the user allows.
>
> **No account, API key or payment is required for its main feature.** To test it that way:
> 1. Install Ollama from https://ollama.com/download and start it.
> 2. In a terminal, run `ollama pull <MODEL>` (<SIZE>). Set the context length to 32K in Ollama's settings.
> 3. Start HieriesCode, pick any folder, and choose the model under "A model on this computer".
> 4. Type: "Create hello.txt with the word hello in it." Approve the edit if asked.
>
> API keys are optional, for people who prefer an online provider. They are encrypted on the user's PC with Windows data protection and sent only to the provider they belong to. We have no server that receives them. Before the first message to an online provider, the app asks for consent; it can be withdrawn in Settings > General.
>
> AI replies can be reported with "Report" under each reply. Recorded data can be deleted in Settings > General.
>
> Closing the window keeps the app in the notification area. Quit from its icon, or turn this off in Settings > General.

**Fill in `<MODEL>` and `<SIZE>` only after that model has completed this exact test on a real PC.** The claim rests on it.

## Why runFullTrust

> HieriesCode is a desktop (Win32) app built with Electron. It needs full trust to open the project folder the user picks, to run developer tools such as git and npm on the user's request, and to talk to model apps on the same PC.

## Questions in the form

| Question | Answer |
| --- | --- |
| Collects or sends personal information | Yes: messages and files go to the online provider the user picks, after consent |
| Uses generative AI | Yes |
| Age rating: users interact or share content | No |
| Age rating: unrestricted internet access | The agent can open web pages; answer as the questionnaire words it |
| Depends on non-Microsoft software | Yes: a local model app or an online provider, named first in the description |

## Before pressing Submit

- [ ] The reserved name is exactly the package's display name (`HieriesCode AI`)
- [ ] Partner Center shows whether the account is individual or company. If individual, ask support whether an *optional* API key is fine under policy 10.8.3
- [ ] The privacy and support pages are live
- [ ] The local model steps above work on a real PC
- [ ] Windows App Certification Kit passes on the x64 package
- [ ] The ARM64 package has run on an ARM64 device, or is left out of this release
