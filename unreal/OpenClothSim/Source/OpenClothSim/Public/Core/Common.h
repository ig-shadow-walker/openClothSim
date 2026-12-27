#pragma once

/**
 * The cloth's core: plain C++17 and the standard library, no engine. Header only, so it can be used
 * anywhere. The same code as `threejs/src/core/`; keep the two the same (`conformance/` checks it).
 */

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <initializer_list>
#include <limits>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace OpenCloth
{
constexpr double Infinity = std::numeric_limits<double>::infinity();
constexpr double Pi = 3.14159265358979323846;

/* Always in double, whatever goes in: a float overload would round where the other cores do not. */
inline double Sqrt(double v) { return std::sqrt(v); }
inline double Abs(double v) { return std::fabs(v); }
inline double Exp(double v) { return std::exp(v); }
inline double Sin(double v) { return std::sin(v); }
inline double Cos(double v) { return std::cos(v); }
inline double Acos(double v) { return std::acos(v); }
inline double Floor(double v) { return std::floor(v); }
inline double Ceiling(double v) { return std::ceil(v); }
inline double Sq(double v) { return v * v; }

template <typename A, typename B>
constexpr std::common_type_t<A, B> Min(A a, B b)
{
    using T = std::common_type_t<A, B>;
    return (T)b < (T)a ? (T)b : (T)a;
}

template <typename A, typename B>
constexpr std::common_type_t<A, B> Max(A a, B b)
{
    using T = std::common_type_t<A, B>;
    return (T)a < (T)b ? (T)b : (T)a;
}

template <typename T>
int Size(const T& list) { return (int)list.size(); }
}
