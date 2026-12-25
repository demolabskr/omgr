//! 고정 영역의 크기 제한과 자리가 모자랄 때 잠시 풀 항목.

use serde::{Deserialize, Serialize};

/// 고정한 열이나 행 하나. 목록의 순서가 고정한 순서다.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct PinItem {
    pub size: f64,
    /// 사용자가 풀 수 없고 자리가 모자라도 풀지 않는다.
    #[serde(default)]
    pub required: bool,
    /// 작은 것부터 잠시 푼다. 같으면 나중에 고정한 것부터다.
    #[serde(default)]
    pub priority: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct PinLimit {
    /// 전체에서 고정 영역이 차지할 수 있는 비율.
    pub ratio: f64,
    /// 가운데에 남길 크기(px).
    pub center: f64,
    /// 고정할 수 있는 개수.
    #[serde(default)]
    pub most: Option<usize>,
}

impl PinLimit {
    /// 고정 영역이 차지할 수 있는 크기.
    pub fn room(&self, total: f64) -> f64 {
        let room = (total * self.ratio).min(total - self.center);
        if room.is_finite() { room.max(0.0) } else { 0.0 }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PinFit {
    pub room: f64,
    /// 고정한 채로 보일지. `items`와 순서가 같다.
    pub shown: Vec<bool>,
    /// 보이는 고정의 크기를 더한 값. 필수 고정만으로 `room`을 넘을 수 있다.
    pub size: f64,
    /// 모두 고정하면 `room`이나 개수 한도를 넘는다.
    pub over: bool,
}

/// 자리가 모자라면 중요도가 낮은 것부터 푼다.
pub fn fit(items: &[PinItem], total: f64, limit: &PinLimit) -> PinFit {
    let room = limit.room(total);
    let mut size: f64 = items.iter().map(|item| item.size).sum();
    let mut count = items.len();
    let fits =
        |size: f64, count: usize| size <= room && limit.most.is_none_or(|most| count <= most);
    let over = !fits(size, count);
    let mut shown = vec![true; items.len()];
    let mut order: Vec<usize> = (0..items.len()).rev().collect();
    order.retain(|&at| items.get(at).is_some_and(|item| !item.required));
    // 순서를 지키는 정렬이라 같은 중요도에서는 나중에 고정한 것이 앞에 남는다.
    order.sort_by(|&a, &b| {
        let priority = |at: usize| items.get(at).map_or(0.0, |item| item.priority);
        priority(a).total_cmp(&priority(b))
    });
    for at in order {
        if fits(size, count) {
            break;
        }
        if let (Some(item), Some(shown)) = (items.get(at), shown.get_mut(at)) {
            *shown = false;
            size -= item.size;
            count -= 1;
        }
    }
    PinFit {
        room,
        shown,
        size,
        over,
    }
}

#[cfg(test)]
#[allow(clippy::float_cmp, reason = "정수로 떨어지는 값만 비교한다")]
mod tests {
    use super::*;

    const WIDTH: PinLimit = PinLimit {
        ratio: 0.7,
        center: 200.0,
        most: None,
    };
    const HEIGHT: PinLimit = PinLimit {
        ratio: 0.6,
        center: 100.0,
        most: None,
    };

    fn item(size: f64) -> PinItem {
        PinItem {
            size,
            required: false,
            priority: 0.0,
        }
    }

    #[test]
    fn ac352_비율과_가운데_최소_크기_가운데_작은_쪽을_쓴다() {
        assert_eq!((WIDTH.room(1000.0), HEIGHT.room(500.0)), (700.0, 300.0));
        assert_eq!((WIDTH.room(500.0), HEIGHT.room(200.0)), (300.0, 100.0));
        assert_eq!((WIDTH.room(150.0), HEIGHT.room(0.0)), (0.0, 0.0));
        assert!(!fit(&[item(280.0), item(20.0)], 500.0, &WIDTH).over);
        assert!(fit(&[item(280.0), item(40.0)], 500.0, &WIDTH).over);
        let two = PinLimit {
            most: Some(2),
            ..WIDTH
        };
        let fitted = fit(&[item(10.0); 3], 1000.0, &two);
        assert_eq!((fitted.shown, fitted.over), (vec![true, true, false], true));
    }

    #[test]
    fn ac353_중요도가_낮고_나중에_고정한_것부터_푼다() {
        let items = [
            PinItem {
                priority: 2.0,
                ..item(100.0)
            },
            item(100.0),
            PinItem {
                required: true,
                ..item(100.0)
            },
            item(100.0),
        ];
        let shown = |total: f64| fit(&items, total, &WIDTH).shown;
        assert_eq!(shown(600.0), [true, true, true, true]);
        assert_eq!(shown(500.0), [true, true, true, false]);
        assert_eq!(shown(400.0), [true, false, true, false]);
        // 필수 고정은 자리가 없어도 남는다.
        let tight = fit(&items, 100.0, &WIDTH);
        assert_eq!(
            (tight.shown, tight.size),
            (vec![false, false, true, false], 100.0)
        );
    }
}
