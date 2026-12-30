/// COLD TRAIL — sealed-answer hunt on Sui.
/// Host seals sha256(normalized_answer || salt) before play. Players lock
/// one guess each. Host reveals answer+salt after close; the contract
/// verifies the commitment, marks correct solvers, and anyone draws
/// winners with native randomness (private entry, generator local).
/// If the host never reveals, anyone can void after the reveal deadline.
/// Randomness rules: docs.sui.io/develop/security/best-practices
/// (private entry, never accept a generator, outcome-independent gas).
/// Not affiliated with or endorsed by Lofi the Yeti. Original work.
module cold_trail::cold_trail;

use std::hash;
use std::string::String;
use sui::clock::Clock;
use sui::event;
use sui::random::{Self, Random};
use sui::table::{Self, Table};

const E_NOT_HOST: u64 = 1;
const E_NOT_OPEN: u64 = 2;
const E_CLOSED: u64 = 3;
const E_ALREADY_GUESSED: u64 = 4;
const E_FULL: u64 = 5;
const E_TOO_EARLY: u64 = 6;
const E_COMMITMENT_MISMATCH: u64 = 7;
const E_NOT_REVEALED: u64 = 8;
const E_BAD_PARAMS: u64 = 9;
const E_TOO_MANY_CLUES: u64 = 10;
const E_UNNORMALIZED_ANSWER: u64 = 11;

const STATE_OPEN: u8 = 0;
const STATE_REVEALED: u8 = 1;
const STATE_DRAWN: u8 = 2;
const STATE_VOIDED: u8 = 3;

const MAX_CLUES: u64 = 5;
const MAX_TITLE_LEN: u64 = 120;
const MAX_CLUE_LEN: u64 = 500;
const MAX_GUESS_LEN: u64 = 200;
const MAX_WINNERS: u64 = 50;
const MAX_ENTRIES_CAP: u64 = 300;

public struct Hunt has key {
    id: UID,
    host: address,
    title: String,
    clues: vector<String>,
    commitment: vector<u8>,
    close_ms: u64,
    reveal_deadline_ms: u64,
    winner_count: u64,
    max_entries: u64,
    entries: Table<address, String>,
    players: vector<address>,
    state: u8,
    answer: Option<String>,
    correct: vector<address>,
    winners: vector<address>,
}

public struct HuntCreated has copy, drop {
    hunt: ID, host: address, title: String, clues: vector<String>,
    commitment: vector<u8>, close_ms: u64, reveal_deadline_ms: u64,
    winner_count: u64, max_entries: u64,
}
public struct ClueAdded has copy, drop { hunt: ID, index: u64, clue: String }
public struct GuessSubmitted has copy, drop {
    hunt: ID, player: address, guess: String, count: u64,
}
public struct Revealed has copy, drop {
    hunt: ID, answer: String, salt: vector<u8>, correct_count: u64,
}
public struct Drawn has copy, drop { hunt: ID, winners: vector<address> }
public struct Voided has copy, drop { hunt: ID }


entry fun create_hunt(
    title: String,
    clues: vector<String>,
    commitment: vector<u8>,
    close_ms: u64,
    reveal_deadline_ms: u64,
    winner_count: u64,
    max_entries: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    assert!(commitment.length() == 32, E_BAD_PARAMS);
    assert!(title.length() > 0 && title.length() <= MAX_TITLE_LEN, E_BAD_PARAMS);
    assert!(clues.length() >= 1 && clues.length() <= MAX_CLUES, E_BAD_PARAMS);
    let mut i = 0;
    while (i < clues.length()) {
        assert!(clues[i].length() > 0 && clues[i].length() <= MAX_CLUE_LEN, E_BAD_PARAMS);
        i = i + 1;
    };
    assert!(winner_count >= 1 && winner_count <= MAX_WINNERS, E_BAD_PARAMS);
    assert!(max_entries >= 1 && max_entries <= MAX_ENTRIES_CAP, E_BAD_PARAMS);
    assert!(close_ms > clock.timestamp_ms(), E_BAD_PARAMS);
    assert!(reveal_deadline_ms > close_ms, E_BAD_PARAMS);
    let hunt = Hunt {
        id: object::new(ctx),
        host: ctx.sender(),
        title,
        clues,
        commitment,
        close_ms,
        reveal_deadline_ms,
        winner_count,
        max_entries,
        entries: table::new(ctx),
        players: vector[],
        state: STATE_OPEN,
        answer: option::none(),
        correct: vector[],
        winners: vector[],
    };
    event::emit(HuntCreated {
        hunt: object::id(&hunt), host: hunt.host, title: hunt.title,
        clues: hunt.clues, commitment: hunt.commitment,
        close_ms, reveal_deadline_ms, winner_count, max_entries,
    });
    transfer::share_object(hunt);
}

entry fun add_clue(hunt: &mut Hunt, clue: String, clock: &Clock, ctx: &TxContext) {
    assert!(ctx.sender() == hunt.host, E_NOT_HOST);
    assert!(hunt.state == STATE_OPEN, E_NOT_OPEN);
    assert!(clock.timestamp_ms() < hunt.close_ms, E_CLOSED);
    assert!(hunt.clues.length() < MAX_CLUES, E_TOO_MANY_CLUES);
    assert!(clue.length() > 0 && clue.length() <= MAX_CLUE_LEN, E_BAD_PARAMS);
    hunt.clues.push_back(clue);
    event::emit(ClueAdded { hunt: object::id(hunt), index: hunt.clues.length() - 1, clue });
}

entry fun submit_guess(hunt: &mut Hunt, guess: String, clock: &Clock, ctx: &TxContext) {
    assert!(hunt.state == STATE_OPEN, E_NOT_OPEN);
    assert!(clock.timestamp_ms() < hunt.close_ms, E_CLOSED);
    assert!(guess.length() > 0 && guess.length() <= MAX_GUESS_LEN, E_BAD_PARAMS);
    let player = ctx.sender();
    assert!(player != hunt.host, E_NOT_HOST);
    assert!(!hunt.entries.contains(player), E_ALREADY_GUESSED);
    assert!(hunt.players.length() < hunt.max_entries, E_FULL);
    hunt.entries.add(player, guess);
    hunt.players.push_back(player);
    event::emit(GuessSubmitted {
        hunt: object::id(hunt), player, guess,
        count: hunt.players.length(),
    });
}

/// Host reveals after close. Aborts unless the commitment matches, so the
/// answer cannot be changed after guesses are locked.
entry fun reveal(
    hunt: &mut Hunt,
    answer: String,
    salt: vector<u8>,
    clock: &Clock,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == hunt.host, E_NOT_HOST);
    assert!(hunt.state == STATE_OPEN, E_NOT_OPEN);
    assert!(clock.timestamp_ms() >= hunt.close_ms, E_TOO_EARLY);
    assert!(clock.timestamp_ms() <= hunt.reveal_deadline_ms, E_CLOSED);
    assert!(salt.length() == 32, E_BAD_PARAMS);
    assert!(is_normalized_ascii(&answer), E_UNNORMALIZED_ANSWER);
    assert!(commitment_for(answer, salt) == hunt.commitment, E_COMMITMENT_MISMATCH);
    let mut correct = vector[];
    let mut i = 0;
    while (i < hunt.players.length()) {
        let player = hunt.players[i];
        if (normalize_ascii(&hunt.entries[player]) == answer) correct.push_back(player);
        i = i + 1;
    };
    hunt.correct = correct;
    hunt.answer = option::some(answer);
    hunt.state = STATE_REVEALED;
    event::emit(Revealed {
        hunt: object::id(hunt), answer, salt, correct_count: hunt.correct.length(),
    });
}

/// Reveal answers must already be normalized ASCII: lowercase letters,
/// digits, single internal spaces, no leading or trailing space. This
/// stops a host sealing one form and revealing a cosmetically different
/// answer that players could not have matched under the published rule.
fun is_normalized_ascii(answer: &String): bool {
    let bytes = answer.as_bytes();
    if (bytes.length() == 0) return false;
    if (bytes[0] == 32 || bytes[bytes.length() - 1] == 32) return false;
    let mut prev_space = false;
    let mut i = 0;
    while (i < bytes.length()) {
        let b = bytes[i];
        let ok = (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 32;
        if (!ok) return false;
        if (b == 32 && prev_space) return false;
        prev_space = b == 32;
        i = i + 1;
    };
    true
}

/// Guess comparison normalizes ASCII in-contract, so "Ice Cave!" and
/// "ice  cave" both match a sealed "ice cave" even if a client sent the
/// guess raw. Non-ASCII bytes are dropped, matching the ASCII answer rule.
fun normalize_ascii(input: &String): String {
    let bytes = input.as_bytes();
    let mut out: vector<u8> = vector[];
    let mut pending_space = false;
    let mut i = 0;
    while (i < bytes.length()) {
        let mut b = bytes[i];
        if (b >= 65 && b <= 90) b = b + 32;
        if ((b >= 97 && b <= 122) || (b >= 48 && b <= 57)) {
            if (pending_space && out.length() > 0) out.push_back(32);
            pending_space = false;
            out.push_back(b);
        } else if (b == 32 || b == 9 || b == 10 || b == 13) {
            pending_space = true;
        };
        i = i + 1;
    };
    out.to_string()
}

/// Domain-separated, length-prefixed commitment: the host cannot shift
/// bytes between answer and salt to change the answer after guesses lock.
fun commitment_for(answer: String, salt: vector<u8>): vector<u8> {
    let mut preimage = b"cold-trail:v3";
    let len = answer.length();
    let mut i = 0;
    while (i < 8) {
        preimage.push_back(((len >> (i * 8)) & 0xff) as u8);
        i = i + 1;
    };
    preimage.append(*answer.as_bytes());
    preimage.append(salt);
    hash::sha2_256(preimage)
}

/// Anyone can void an unrevealed hunt after the reveal deadline.
entry fun void_hunt(hunt: &mut Hunt, clock: &Clock) {
    assert!(hunt.state == STATE_OPEN, E_NOT_OPEN);
    assert!(clock.timestamp_ms() > hunt.reveal_deadline_ms, E_TOO_EARLY);
    hunt.state = STATE_VOIDED;
    event::emit(Voided { hunt: object::id(hunt) });
}

/// Anyone draws after reveal. Private entry consuming Random (0x8);
/// full shuffle of the correct set, then take winner_count, so gas does
/// not depend on who wins. Fewer correct than winners: all of them win.
entry fun draw(hunt: &mut Hunt, r: &Random, ctx: &mut TxContext) {
    assert!(hunt.state == STATE_REVEALED, E_NOT_REVEALED);
    let mut pool = hunt.correct;
    let mut generator = random::new_generator(r, ctx);
    generator.shuffle(&mut pool);
    let take = if (pool.length() < hunt.winner_count) pool.length()
        else hunt.winner_count;
    let mut winners = vector[];
    let mut i = 0;
    while (i < take) {
        winners.push_back(pool[i]);
        i = i + 1;
    };
    hunt.winners = winners;
    hunt.state = STATE_DRAWN;
    event::emit(Drawn { hunt: object::id(hunt), winners: hunt.winners });
}

// ---- read helpers (also used by tests) ----
public fun state(hunt: &Hunt): u8 { hunt.state }
public fun player_count(hunt: &Hunt): u64 { hunt.players.length() }
public fun correct_count(hunt: &Hunt): u64 { hunt.correct.length() }
public fun winners(hunt: &Hunt): vector<address> { hunt.winners }
public fun host(hunt: &Hunt): address { hunt.host }

// ================= tests =================
#[test_only]
use sui::clock;
#[test_only]
use sui::test_scenario::{Self as ts, Scenario};

#[test_only]
const HOST: address = @0xA11CE;
#[test_only]
const P1: address = @0xB1;
#[test_only]
const P2: address = @0xB2;
#[test_only]
const P3: address = @0xB3;

#[test_only]
fun test_salt(): vector<u8> {
    b"salt123-salt123-salt123-salt1234"
}

#[test_only]
fun setup(scenario: &mut Scenario, winner_count: u64) {
    ts::next_tx(scenario, HOST);
    {
        let mut clk = clock::create_for_testing(ts::ctx(scenario));
        clock::set_for_testing(&mut clk, 1_000);
        create_hunt(
            b"Where does the yeti sleep?".to_string(),
            vector[b"Follow the ember prints".to_string()],
            commitment_for(b"ice cave".to_string(), test_salt()),
            2_000, 5_000, winner_count, 300, &clk, ts::ctx(scenario),
        );
        clock::share_for_testing(clk);
    };
}

#[test_only]
fun set_time(scenario: &mut Scenario, who: address, ms: u64) {
    ts::next_tx(scenario, who);
    let mut clk = ts::take_shared<Clock>(scenario);
    clock::set_for_testing(&mut clk, ms);
    ts::return_shared(clk);
}

#[test_only]
fun guess(scenario: &mut Scenario, who: address, g: vector<u8>) {
    ts::next_tx(scenario, who);
    let mut hunt = ts::take_shared<Hunt>(scenario);
    let clk = ts::take_shared<Clock>(scenario);
    submit_guess(&mut hunt, g.to_string(), &clk, ts::ctx(scenario));
    ts::return_shared(clk);
    ts::return_shared(hunt);
}

#[test]
fun full_flow_reveal_and_draw() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    guess(&mut scenario, P1, b"ice cave");
    guess(&mut scenario, P2, b"snow hut");
    guess(&mut scenario, P3, b"ice cave");
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let clk = ts::take_shared<Clock>(&scenario);
        reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
        assert!(state(&hunt) == STATE_REVEALED);
        assert!(correct_count(&hunt) == 2);
        ts::return_shared(clk);
        ts::return_shared(hunt);
    };
    ts::next_tx(&mut scenario, @0x0);
    {
        random::create_for_testing(ts::ctx(&mut scenario));
    };
    ts::next_tx(&mut scenario, P2);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let r = ts::take_shared<Random>(&scenario);
        draw(&mut hunt, &r, ts::ctx(&mut scenario));
        assert!(state(&hunt) == STATE_DRAWN);
        assert!(winners(&hunt).length() == 1);
        let w = winners(&hunt)[0];
        assert!(w == P1 || w == P3);
        ts::return_shared(r);
        ts::return_shared(hunt);
    };
    ts::end(scenario);
}

#[test]
#[expected_failure(abort_code = E_COMMITMENT_MISMATCH)]
fun reveal_wrong_answer_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    reveal(&mut hunt, b"snow hut".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
    abort 999
}

#[test]
#[expected_failure(abort_code = E_NOT_HOST)]
fun non_host_reveal_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    set_time(&mut scenario, P1, 2_500);
    ts::next_tx(&mut scenario, P1);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
    abort 999
}

#[test]
#[expected_failure(abort_code = E_ALREADY_GUESSED)]
fun double_guess_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    guess(&mut scenario, P1, b"ice cave");
    guess(&mut scenario, P1, b"snow hut");
    abort 999
}

#[test]
#[expected_failure(abort_code = E_CLOSED)]
fun late_guess_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    set_time(&mut scenario, P1, 2_000);
    guess(&mut scenario, P1, b"ice cave");
    abort 999
}

#[test]
fun void_after_deadline() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    guess(&mut scenario, P1, b"ice cave");
    set_time(&mut scenario, P1, 5_001);
    ts::next_tx(&mut scenario, P1);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let clk = ts::take_shared<Clock>(&scenario);
        void_hunt(&mut hunt, &clk);
        assert!(state(&hunt) == STATE_VOIDED);
        ts::return_shared(clk);
        ts::return_shared(hunt);
    };
    ts::end(scenario);
}

#[test]
#[expected_failure(abort_code = E_TOO_EARLY)]
fun void_before_deadline_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    set_time(&mut scenario, P1, 4_999);
    ts::next_tx(&mut scenario, P1);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    void_hunt(&mut hunt, &clk);
    abort 999
}

#[test]
fun draw_fewer_solvers_than_winners() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 5);
    guess(&mut scenario, P1, b"ice cave");
    guess(&mut scenario, P2, b"snow hut");
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let clk = ts::take_shared<Clock>(&scenario);
        reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
        ts::return_shared(clk);
        ts::return_shared(hunt);
    };
    ts::next_tx(&mut scenario, @0x0);
    random::create_for_testing(ts::ctx(&mut scenario));
    ts::next_tx(&mut scenario, HOST);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let r = ts::take_shared<Random>(&scenario);
        draw(&mut hunt, &r, ts::ctx(&mut scenario));
        assert!(winners(&hunt).length() == 1);
        assert!(winners(&hunt)[0] == P1);
        ts::return_shared(r);
        ts::return_shared(hunt);
    };
    ts::end(scenario);
}

#[test]
#[expected_failure(abort_code = E_NOT_REVEALED)]
fun draw_before_reveal_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    ts::next_tx(&mut scenario, @0x0);
    random::create_for_testing(ts::ctx(&mut scenario));
    ts::next_tx(&mut scenario, HOST);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let r = ts::take_shared<Random>(&scenario);
    draw(&mut hunt, &r, ts::ctx(&mut scenario));
    abort 999
}

#[test]
#[expected_failure(abort_code = E_TOO_EARLY)]
fun reveal_before_close_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    ts::next_tx(&mut scenario, HOST);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
    abort 999
}

#[test]
#[expected_failure(abort_code = E_NOT_HOST)]
fun host_cannot_guess() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    guess(&mut scenario, HOST, b"ice cave");
    abort 999
}

#[test]
#[expected_failure(abort_code = E_CLOSED)]
fun reveal_after_deadline_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    set_time(&mut scenario, HOST, 5_001);
    ts::next_tx(&mut scenario, HOST);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
    abort 999
}

#[test]
#[expected_failure(abort_code = E_UNNORMALIZED_ANSWER)]
fun reveal_unnormalized_answer_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    reveal(&mut hunt, b"Ice Cave!".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
    abort 999
}

#[test]
fun unnormalized_guesses_match_normalized_answer() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 2);
    guess(&mut scenario, P1, b"  ICE   Cave!! ");
    guess(&mut scenario, P2, b"ice-cave");
    guess(&mut scenario, P3, b"snow hut");
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let clk = ts::take_shared<Clock>(&scenario);
        reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
        // P1 matches after normalization; P2 "icecave" does not.
        assert!(correct_count(&hunt) == 1);
        ts::return_shared(clk);
        ts::return_shared(hunt);
    };
    ts::end(scenario);
}

#[test]
#[expected_failure(abort_code = E_NOT_HOST)]
fun non_host_add_clue_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    ts::next_tx(&mut scenario, P1);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    add_clue(&mut hunt, b"sneaky clue".to_string(), &clk, ts::ctx(&mut scenario));
    abort 999
}

#[test]
#[expected_failure(abort_code = E_NOT_OPEN)]
fun void_after_reveal_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    guess(&mut scenario, P1, b"ice cave");
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let clk = ts::take_shared<Clock>(&scenario);
        reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
        ts::return_shared(clk);
        ts::return_shared(hunt);
    };
    set_time(&mut scenario, P1, 5_001);
    ts::next_tx(&mut scenario, P1);
    let mut hunt = ts::take_shared<Hunt>(&scenario);
    let clk = ts::take_shared<Clock>(&scenario);
    void_hunt(&mut hunt, &clk);
    abort 999
}

#[test]
#[expected_failure(abort_code = E_NOT_REVEALED)]
fun double_draw_aborts() {
    let mut scenario = ts::begin(HOST);
    setup(&mut scenario, 1);
    guess(&mut scenario, P1, b"ice cave");
    set_time(&mut scenario, HOST, 2_500);
    ts::next_tx(&mut scenario, HOST);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let clk = ts::take_shared<Clock>(&scenario);
        reveal(&mut hunt, b"ice cave".to_string(), test_salt(), &clk, ts::ctx(&mut scenario));
        ts::return_shared(clk);
        ts::return_shared(hunt);
    };
    ts::next_tx(&mut scenario, @0x0);
    random::create_for_testing(ts::ctx(&mut scenario));
    ts::next_tx(&mut scenario, P1);
    {
        let mut hunt = ts::take_shared<Hunt>(&scenario);
        let r = ts::take_shared<Random>(&scenario);
        draw(&mut hunt, &r, ts::ctx(&mut scenario));
        assert!(state(&hunt) == STATE_DRAWN);
        draw(&mut hunt, &r, ts::ctx(&mut scenario));
        abort 999
    }
}
