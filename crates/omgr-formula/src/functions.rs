//! 쓸 수 있는 함수의 목록. 추천, 인수 도움말과 검증이 같은 정보를 쓴다.

/// 계산할 수 있는 함수.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Function {
    Sum,
    Average,
    Max,
    Min,
    Count,
    Round,
    Abs,
    If,
    And,
    Or,
    Not,
    SumIf,
    CountIf,
    AverageIf,
    IfError,
    IsError,
    IsBlank,
}

/// 인수의 종류.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Number,
    /// 숫자나 숫자의 범위.
    Numbers,
    Logical,
    Any,
    Range,
    /// `">=3"`처럼 적는 조건이나 견줄 값.
    Criteria,
}

#[derive(Clone, Copy, Debug)]
pub struct Parameter {
    /// 문구를 고르는 이름.
    pub name: &'static str,
    pub kind: Kind,
    pub optional: bool,
    /// 이 인수를 여러 번 적을 수 있다. 마지막 인수만 그럴 수 있다.
    pub repeats: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Signature {
    pub function: Function,
    pub name: &'static str,
    pub parameters: &'static [Parameter],
    pub example: &'static str,
}

const fn one(name: &'static str, kind: Kind) -> Parameter {
    Parameter {
        name,
        kind,
        optional: false,
        repeats: false,
    }
}

const fn optional(name: &'static str, kind: Kind) -> Parameter {
    Parameter {
        name,
        kind,
        optional: true,
        repeats: false,
    }
}

const fn many(name: &'static str, kind: Kind) -> Parameter {
    Parameter {
        name,
        kind,
        optional: false,
        repeats: true,
    }
}

use Function as F;
use Kind as K;

/// 지원하는 함수. 이름 순서가 아니라 자주 쓰는 순서다.
pub const FUNCTIONS: &[Signature] = &[
    Signature {
        function: F::Sum,
        name: "SUM",
        parameters: &[many("number", K::Numbers)],
        example: "=SUM(A1:A10)",
    },
    Signature {
        function: F::Average,
        name: "AVERAGE",
        parameters: &[many("number", K::Numbers)],
        example: "=AVERAGE(A1:A10)",
    },
    Signature {
        function: F::Count,
        name: "COUNT",
        parameters: &[many("value", K::Numbers)],
        example: "=COUNT(A1:A10)",
    },
    Signature {
        function: F::Max,
        name: "MAX",
        parameters: &[many("number", K::Numbers)],
        example: "=MAX(A1:A10)",
    },
    Signature {
        function: F::Min,
        name: "MIN",
        parameters: &[many("number", K::Numbers)],
        example: "=MIN(A1:A10)",
    },
    Signature {
        function: F::If,
        name: "IF",
        parameters: &[
            one("condition", K::Logical),
            one("then", K::Any),
            optional("otherwise", K::Any),
        ],
        example: "=IF(A1>=10,\"많음\",\"적음\")",
    },
    Signature {
        function: F::Round,
        name: "ROUND",
        parameters: &[one("number", K::Number), optional("digits", K::Number)],
        example: "=ROUND(A1,2)",
    },
    Signature {
        function: F::Abs,
        name: "ABS",
        parameters: &[one("number", K::Number)],
        example: "=ABS(A1-B1)",
    },
    Signature {
        function: F::SumIf,
        name: "SUMIF",
        parameters: &[
            one("range", K::Range),
            one("criteria", K::Criteria),
            optional("sumRange", K::Range),
        ],
        example: "=SUMIF(A1:A10,\">=3\",B1:B10)",
    },
    Signature {
        function: F::CountIf,
        name: "COUNTIF",
        parameters: &[one("range", K::Range), one("criteria", K::Criteria)],
        example: "=COUNTIF(A1:A10,\">=3\")",
    },
    Signature {
        function: F::AverageIf,
        name: "AVERAGEIF",
        parameters: &[
            one("range", K::Range),
            one("criteria", K::Criteria),
            optional("averageRange", K::Range),
        ],
        example: "=AVERAGEIF(A1:A10,\">=3\",B1:B10)",
    },
    Signature {
        function: F::And,
        name: "AND",
        parameters: &[many("condition", K::Logical)],
        example: "=AND(A1>0,B1>0)",
    },
    Signature {
        function: F::Or,
        name: "OR",
        parameters: &[many("condition", K::Logical)],
        example: "=OR(A1>0,B1>0)",
    },
    Signature {
        function: F::Not,
        name: "NOT",
        parameters: &[one("condition", K::Logical)],
        example: "=NOT(A1>0)",
    },
    Signature {
        function: F::IfError,
        name: "IFERROR",
        parameters: &[one("value", K::Any), one("otherwise", K::Any)],
        example: "=IFERROR(A1/B1,0)",
    },
    Signature {
        function: F::IsError,
        name: "ISERROR",
        parameters: &[one("value", K::Any)],
        example: "=ISERROR(A1/B1)",
    },
    Signature {
        function: F::IsBlank,
        name: "ISBLANK",
        parameters: &[one("value", K::Any)],
        example: "=ISBLANK(A1)",
    },
];

/// 이름은 알지만 아직 지원하지 않는 함수. 오타와 구분해 알린다.
pub const PLANNED: &[&str] = &[
    "MOD",
    "POWER",
    "MEDIAN",
    "IFS",
    "LEFT",
    "RIGHT",
    "MID",
    "LEN",
    "CONCAT",
    "TODAY",
    "NOW",
    "YEAR",
    "MONTH",
    "DAY",
    "VALUE",
    "TEXT",
    "DATEVALUE",
    "VLOOKUP",
    "XLOOKUP",
    "INDEX",
    "MATCH",
    "RANK",
    "LARGE",
    "SMALL",
    "NPV",
    "IRR",
    "PMT",
    "FV",
];

impl Function {
    /// 대소문자를 가리지 않고 찾는다.
    #[must_use]
    pub fn find(name: &str) -> Option<Self> {
        FUNCTIONS
            .iter()
            .find(|item| item.name.eq_ignore_ascii_case(name))
            .map(|item| item.function)
    }

    #[must_use]
    pub fn signature(self) -> &'static Signature {
        FUNCTIONS
            .iter()
            .find(|item| item.function == self)
            .unwrap_or(&FUNCTIONS[0])
    }

    #[must_use]
    pub fn name(self) -> &'static str {
        self.signature().name
    }

    /// 받을 수 있는 인수의 가장 적은 수와 가장 많은 수. 끝이 없으면 `None`이다.
    #[must_use]
    pub fn arity(self) -> (usize, Option<usize>) {
        let parameters = self.signature().parameters;
        let least = parameters.iter().filter(|item| !item.optional).count();
        let endless = parameters.last().is_some_and(|item| item.repeats);
        (least, (!endless).then_some(parameters.len()))
    }
}
