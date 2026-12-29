# Beta test plan for 0.2.13

For three to five developers who use at least one of the agents on their own Windows 11 computer. About 30 minutes, then normal work for a week,
then the [feedback template](TESTER_FEEDBACK_TEMPLATE.md).

**For testers:** use a normal project, but nothing secret on the first day. If anything gets in the way of your work, exit A2A or uninstall it, and
tell us. Do not turn off any Windows protection for this test: if Windows blocks the installer, that is a result.

**Tested here** says what the developer has already checked. *Copy* = the real installer with separate folders and invented data. *Own* = the
developer's own installation in daily use. None of it replaces a tester: all of it happened on one computer.

| # | Do this | It is right when | Tested here | Needs a tester |
|---|---|---|---|---|
| 1 | Compare the checksum and install | It ends without administrator rights; note what Windows warns about | Copy | **Yes:** a computer that never had A2A |
| 2 | Go through the setup | You need no help, and under two minutes | Copy: under 30 s without reading time | **Yes:** a person who does not know it |
| 3 | Look at the list of agents | Your agents are found, others say so | Copy, Own | Yes: other installations |
| 4 | Connect them; in Codex enter `/hooks` | *Reporting* appears after a new session | Own | Yes |
| 5 | Give an agent a task that needs approval | *Working*, *Needs approval*, *Your turn* follow within seconds | Copy, Own | Yes |
| 6 | Open *Conversations*, search a word | Prompt and answer are there, and the word is found | Copy, Own | Yes |
| 7 | Open *Token usage* after a few prompts | Numbers grow; what is missing says "–" or "Partial", not zero | Own | Yes |
| 8 | *Projects*: give a folder a name, start a new session there | The session is under that project | Copy | Yes |
| 9 | Use two agents at the same time, open *Parallel activity* | Both lines overlap at the right time | Copy, Own | Yes |
| 10 | Restart Windows and sign in | A2A runs, and a new session appears | Only imitated | **Yes:** a real restart |
| 11 | *Pause recording*, send a prompt, resume | That prompt is not in the history | Copy | Yes |
| 12 | *Lock now*; delete one conversation | The page is closed until you open it again; the conversation is gone | Copy | Yes |
| 13 | Work normally for a week | Agents feel the same; tell us if anything slows down | Own: a hook takes about 75 ms | **Yes** |
| 14 | Run a newer installer, keep the proposed choice | Agents, history and settings are still there | Copy | When there is a newer version |
| 15 | Uninstall | Agents work, their settings have no A2A entry, the history is still in `.a2a` | Copy | **Yes** |

## Stop the beta and fix first, if
an agent is slowed down, blocked or changed · a prompt, answer or credential leaves a computer · a history is lost · uninstalling breaks an agent.

## The beta was useful, if
at least three of five finish the setup without help, and at least two say they would use A2A every day. These numbers are a proposal; the owner decides.
