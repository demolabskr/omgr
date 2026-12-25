// 화면을 그대로 둔 채 다시 조회하는 일의 대기열. 한 번에 하나만 하고, 그사이 청한 것은 모아서 한 번에 한다.
// 표를 모른다. 언제 해도 되는지, 무엇을 받아 어떻게 반영하는지는 부르는 쪽이 정한다.

export class QuietRefresh {
  #canStart;
  #run;
  #failed;
  #idle;
  /** 다음 조회를 기다리는 쪽과 그 조회가 받은 하위 행까지 새로 받아야 하는지 */
  #waiters = [];
  #fresh = false;
  /** 지금 하는 조회 `{ controller, waiters, fresh }`. 보통의 조회가 대신하면 다른 것이 된다. */
  #turn = null;
  #closed = false;

  /**
   * `canStart()`는 지금 시작해도 되는지, `run({ signal, reuse })`는 끝났으면 참, 나중에 다시 해야 하면 거짓이다.
   * `failed(error)`는 받은 답을 반영하지 못했을 때, `idle()`은 더 할 것이 없을 때 부른다.
   */
  constructor({ canStart, run, failed, idle }) {
    this.#canStart = canStart;
    this.#run = run;
    this.#failed = failed;
    this.#idle = idle;
  }

  get running() {
    return this.#turn !== null;
  }

  /** 다시 조회하고 끝나면 이행한다. `reuse`면 받은 하위 행을 그대로 쓴다. */
  request({ reuse = false } = {}) {
    if (this.#closed) return Promise.resolve();
    if (!reuse) this.#fresh = true;
    return new Promise((resolve) => {
      this.#waiters.push(resolve);
      this.resume();
    });
  }

  /** 막던 일이 끝났다. 미뤄 둔 것이 있으면 시작한다. */
  resume() {
    if (this.#closed || this.#turn || this.#waiters.length === 0 || !this.#canStart()) return;
    const turn = { controller: new AbortController(), waiters: this.#waiters, fresh: this.#fresh };
    this.#waiters = [];
    this.#fresh = false;
    this.#turn = turn;
    this.#go(turn);
  }

  async #go(turn) {
    let done = true;
    try {
      done = await this.#run({ signal: turn.controller.signal, reuse: !turn.fresh });
    } catch (error) {
      if (this.#turn === turn) this.#failed(error);
    }
    // 그사이 대신한 조회가 있거나 표를 없앴으면 기다리던 쪽은 이미 놓아주었다.
    if (this.#turn !== turn) return;
    this.#turn = null;
    if (done) for (const resolve of turn.waiters) resolve();
    else {
      this.#waiters.unshift(...turn.waiters);
      this.#fresh ||= turn.fresh;
    }
    this.resume();
    if (!this.#turn) this.#idle();
  }

  /** 보통의 조회가 대신하거나 조회를 멈췄다. 중단 신호를 듣지 않는 요청이어도 기다리던 쪽을 붙잡지 않는다. */
  supersede() {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = null;
    turn.controller.abort();
    for (const resolve of turn.waiters) resolve();
  }

  dispose() {
    this.#closed = true;
    this.supersede();
    for (const resolve of this.#waiters.splice(0)) resolve();
  }
}
