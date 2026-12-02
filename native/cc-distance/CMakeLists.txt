cmake_minimum_required(VERSION 3.20)
project(hemyrso_cc_distance LANGUAGES CXX)

if(NOT DEFINED CCCORELIB_SOURCE_DIR)
  message(FATAL_ERROR "Set CCCORELIB_SOURCE_DIR to the pinned CCCoreLib checkout")
endif()
find_package(Git REQUIRED)
execute_process(COMMAND "${GIT_EXECUTABLE}" rev-parse HEAD
  WORKING_DIRECTORY "${CCCORELIB_SOURCE_DIR}" OUTPUT_VARIABLE core_revision
  OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
execute_process(COMMAND "${GIT_EXECUTABLE}" rev-parse HEAD
  WORKING_DIRECTORY "${CCCORELIB_SOURCE_DIR}/extern/nanoflann" OUTPUT_VARIABLE nano_revision
  OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
if(NOT core_revision STREQUAL "38bd1542efa51db7e1afd93c61102a86210e2f1c" OR
   NOT nano_revision STREQUAL "a9051da7436ec43d2503ff6414e9e53ed2eebd0c")
  message(FATAL_ERROR "Unexpected CCCoreLib or nanoflann revision")
endif()
foreach(repo "${CCCORELIB_SOURCE_DIR}" "${CCCORELIB_SOURCE_DIR}/extern/nanoflann")
  execute_process(COMMAND "${GIT_EXECUTABLE}" status --porcelain --untracked-files=no
    WORKING_DIRECTORY "${repo}" OUTPUT_VARIABLE dirty
    OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
  if(dirty)
    message(FATAL_ERROR "CCCoreLib and nanoflann tracked sources must be unmodified")
  endif()
endforeach()
set(CCCORELIB_SHARED ON CACHE BOOL "" FORCE)
set(CCCORELIB_USE_CGAL OFF CACHE BOOL "" FORCE)
set(CCCORELIB_USE_TBB OFF CACHE BOOL "" FORCE)
set(CCCORELIB_USE_QT_CONCURRENT OFF CACHE BOOL "" FORCE)
set(CCCORELIB_USE_SYSTEM_NANOFLANN OFF CACHE BOOL "" FORCE)
add_subdirectory("${CCCORELIB_SOURCE_DIR}" cccorelib)
add_executable(hemyrso-cc-distance main.cpp)
target_compile_features(hemyrso-cc-distance PRIVATE cxx_std_17)
target_link_libraries(hemyrso-cc-distance PRIVATE CCCoreLib::CCCoreLib)
if(WIN32)
  add_custom_command(TARGET hemyrso-cc-distance POST_BUILD
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different
      "$<TARGET_FILE:CCCoreLib>" "$<TARGET_FILE_DIR:hemyrso-cc-distance>")
endif()
