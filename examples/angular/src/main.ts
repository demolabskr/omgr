// 라이브러리의 나머지 컴파일을 브라우저에서 한다. `ng build`로 묶는 앱에는 필요 없다.
import "@angular/compiler";
import { provideZonelessChangeDetection } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { App } from "./app";

bootstrapApplication(App, { providers: [provideZonelessChangeDetection()] });
