import { Component, inject, Injectable, input, signal } from "@angular/core";

/** 셀 컴포넌트에도 바깥의 주입이 그대로 이어진다. */
@Injectable()
export class Greeting {
  readonly text = signal("@");
}

@Component({
  selector: "job-owner",
  template: `<button type="button" class="owner" (click)="hello()">{{ greeting.text() }}{{ value() }}{{ count() > 0 ? " " + count() : "" }}</button>`,
})
export class Owner {
  readonly value = input("");
  readonly row = input.required<{ key: string }>();
  readonly options = input.required<{ onHello: (key: string) => void }>();
  readonly greeting = inject(Greeting);
  readonly count = signal(0);

  hello() {
    this.count.update((count) => count + 1);
    this.options().onHello(this.row().key);
  }
}
