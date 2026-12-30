# COLD TRAIL demo script (target 3:30–4:00)

Opens on the live race. Narration lines, one per scene. Recorded at
mobile viewport, assembled with ffmpeg. Sample hunts labelled sample;
all chain data real Sui testnet. Voice note at the end.

1. (Space mode, live sample hunt countdown) "This hunt is live right now. The countdown is running on a big screen, trackers are locking in their guesses from their phones, and the answer was sealed on Sui before the first person played. Nobody, including the host who wrote the riddle, can change that answer now, and the host cannot hand-pick the winners later. That is the whole point of Cold Trail."

2. (Result, winners) "And this is how a hunt ends. The host reveals, the contract itself checks every single guess against the sealed answer, and then Sui native randomness draws the winners in the open, in one transaction anyone can inspect. Follow the tracks. Prove it was fair. That is not a slogan on a slide, it is what the chain just did."

3. (Home) "Community hunts usually run on trust. The host knows the answer, guesses disappear into a chat thread, and everyone simply hopes the winners were picked fairly when prizes are on the line. Hope is not a system. Cold Trail removes the hope and replaces it with proof that any player, judge or sceptic can check without asking us."

4. (Create) "A host writes the clues and the answer on their phone. The app normalises the answer, salts it with thirty two random bytes, hashes it, and publishes only the commitment on-chain. The answer itself never touches the chain in plain text. The host downloads a recovery file, so control can be restored on another device if the phone is lost."

5. (Sample hunt open) "Players open one link on a phone. No wallet, no gas, no seed phrase, and no sign up wall before they can read the hunt. They follow the clues, type one guess, and lock it in with sponsored gas. One guess per account, enforced by the contract. The host account cannot enter its own hunt, though a host with extra Google accounts could still enter, like any giveaway. Accounts here are custodial. A stranger goes from link to locked guess in under thirty seconds."

6. (Hunt countdown) "The close time is on-chain time, read from the Sui clock object, not a timer on somebody's laptop. After the close, late guesses abort inside the contract itself. Nobody can sneak one in, not the host, not us, and not a bot that found the link late. The hunt rules live in Move code. Accounts are custodial, the worker holds the sponsored keys, and we say that plainly."

7. (Result) "At reveal, the host publishes the answer and the salt. The contract refuses an unnormalized answer, recomputes the seal, and refuses the reveal unless it matches the commitment made before the first guess. Then it normalizes every guess itself and marks who was right, on-chain. If the host never reveals by the deadline, anyone can void the hunt instead."

8. (Verify) "A judge opens the verify page and sees the sealed commitment, the clues, every entry, the reveal with its salt, the correct solvers, the winners, and explorer links for every transaction. Events come through the worker with explorer links for an independent check, and nothing is read from local storage. One tap recomputes the hash in the browser and compares it with the seal."

9. (Share / space) "Sharing uses the phone share sheet for the hunt link and for the result card, so a community can spread the hunt in the apps they already use. Where sharing files is not supported, the card downloads as an image instead. Space mode puts the same hunt on a big screen for a live call, readable from the back of the room."

10. (Home) "Honest limits, plainly. Guesses are public on-chain today, so a copycat could mirror a visible guess, and sealed guesses are the next step. Sign-in is Google Sign-In wired behind one interface, and every write needs a verified Google account except guessing on the labelled sample hunt. It is not zkLogin, and we do not call it that. A host can still withhold a reveal and let a hunt void, because there is no bond yet. Cold Trail. Sealed before play. Drawn in the open."

Voice: Aria, speed 105, chosen by Joseph. Watch once before submitting.
