# Phase 5: consultation, conference, held calls (plan)

The phases come from the UCC-client comparison of 25.10.2026: 1 shell with soft navigation, 2 top bar and call manager, 3 workspaces and widgets,
4 favourites (and a company address book), 5 the engine. Phases 1, 2 and the favourites of 4 are done; 3 and the address book of 4 are open.

Phase 5 needs no outside telephone system: MatPhone is the PBX (a B2BUA on SIPSorcery), so everything below is work in `Telephony/` and the call cards.

## What the engine has today

- `ActiveCall` is strictly two parties (`A`, `B`) with one `MediaBridge` (what arrives on one port is sent on the other).
- Hold is a re-INVITE / WebRTC direction per leg (`Leg.SetHold`); the other party hears silence.
- Transfer is blind only (`CallManager.Transfer`: the transferring leg hangs up, the party that stays is routed to the new number); a phone's REFER does the same.
- The web phone already keeps several calls (`phone-core.js` `calls` by leg); the server can set up a second leg for the same browser.

## Steps

1. **Consultation and attended transfer ("Rückfrage", "Verbinden")**
   - Card of a call in talk: "Rückfrage" holds it and opens the target field; the second call is a normal outgoing call of the same person.
   - While both exist: "Verbinden" joins the two other parties (`CallManager.Join(legOfCall1, legOfCall2)`: both bridges end, one new bridge between the
     parties that stay, the person's two legs hang up), "Zurück" ends the consultation and takes the first call off hold, "Wechseln" toggles.
   - Desk phones: REFER with `Replaces` (attended transfer of SIP phones) maps to the same `Join`.
   - Log: one call record per call as today; the joined call gets the transferring person as `HandledBy`.
   - Tests: CallManager unit test with fake legs; e2e with three browsers (A calls B, B consults C, B joins A and C, A and C hear each other).
2. **List of held calls** — the call manager groups the cards: active on top, held below in a compact list (who, how long held, "Zurück holen").
   Optional: a held call that waits longer than N seconds rings back (setting).
3. **Three-party conference (ad hoc)** — from a consultation: "Konferenz" puts both calls into one `MediaMixer` (decode G.711 to PCM, each port hears the
   sum of the others, encode again; 20 ms frames, clipping). The person who started it can drop a party or leave (then the other two stay connected).
4. **Switchboard ("Vermittlungsplatz")** and **web widget** — belong to phase 3 (workspaces/widgets); left until phase 3 is decided.

## Open questions (for the owner)

- Conference: only ad hoc (three, maybe up to five parties from running calls), or also **conference rooms** with an own extension/number and PIN to dial
  in (as Starface's conference widget)? Rooms need a number, a PIN, a page and the mixer for many ports.
- Held calls: should a call held too long **ring back** to the person who held it (and after how long)?
- Consultation on a desk phone: are SIP desk phones in use that need REFER/Replaces, or is the browser enough for now?
- Order: attended transfer first (most needed in daily work), then the held list, then the conference — or the conference earlier?
