// HTML로 만든 표가 이름으로 부를 함수를 등록한다. 모든 자료는 가상이다.
import { register } from "omgr";

const PEOPLE = ["김하늘", "이바다", "박구름", "최나무", "김철수", "정이슬", "한가람", "오별"];
const TEAMS = { dev: "개발실", web: "웹팀", app: "앱팀", sales: "영업실" };
const WORK = ["화면 점검", "문서 정리", "자료 확인", "일정 조율", "Apple 기기 시험", "배포 준비"];

const tasks = Array.from({ length: 96 }, (_, index) => {
  const team = Object.keys(TEAMS)[index % 4];
  const day = new Date(Date.UTC(2026, 0, 1 + index * 2)).toISOString().slice(0, 10);
  return {
    key: `task-${String(index + 1).padStart(3, "0")}`,
    title: `${WORK[index % WORK.length]} ${index + 1}`,
    owner: PEOPLE[index % PEOPLE.length],
    team,
    hours: index % 9 === 0 ? null : (index * 7) % 23,
    due: index % 11 === 0 ? null : day,
    done: index % 3 === 0 ? "yes" : "no",
  };
});

register("tasks", async () => tasks);
register("teamName", (value) => TEAMS[value] ?? value);
register("dateOrNone", (value) => value ?? "정하지 않음");
register("doneText", (value) => (value === "yes" ? "끝남" : "진행 중"));
register("people", async (text) => PEOPLE.filter((name) => name.includes(text)).map((name) => ({ value: name, label: name })));
register("taskNote", ({ row }) => `${row.owner} 담당, ${TEAMS[row.team]} 업무입니다. 예상 시간은 ${row.hours ?? "미정"}입니다.`);
